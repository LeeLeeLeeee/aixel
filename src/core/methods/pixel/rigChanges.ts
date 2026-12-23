/**
 * Edit builders for the `rig-part` layer (docs/contracts/m5-rig.md 1-2 – 1-4). Each returns the changes of one
 * edit bundle as `value` changes, so undo, redo and the hash checks are the ones every edit uses. Compound edits
 * replace the whole layer: the before value is the layer as it was, so undo is exact.
 */
import type { BlobRef } from '../../blobs'
import { CellsChangedError } from '../../draftErrors'
import type { EditChange, ValueChange } from '../../edits'
import { canonicalJson } from '../../hash'
import type { JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../png'
import { SHAPE_NAME, type RigMotionPlan } from '../../../shared/rig'
import { guideSpans, type GuideShape, buildGuideCutInput, hiddenGuideSpans, partsAllowedByGuides } from '../../../shared/partGuides'
import { editedDither } from './ditherMarks'
import type { PixelDocument, Point, RigPart, RigPartLayer, RigCutCleanup, RigPlacement, RigShape } from './document'
import { BODY_KINDS, currentCutCleanup, cutCleanupSource, renderFrame, rigDrawOrder } from './render'
import type { PartrigMotionJson, PartrigPartsJson, PartrigVariantJson } from './rigFolder'
import { solveSkeleton, solvedCell } from './rigSolve'
import { addWeaponBone, removeWeaponBone, type HeldItem } from './weaponBone'
import { angleFromVariant, attachMap, framePlacements, partrigSymbolColors, resolveCopies, rigSlotIds, turnedFrom, variantOf, variantToShape } from './rigFolderIo'
import { partGuideHash } from './guideEdits'

const json = (value: unknown): JsonValue => structuredClone(value) as JsonValue
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)
const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y

export function rigLayerAt(doc: PixelDocument, layerId: string): { index: number; layer: RigPartLayer } {
  const index = doc.layers.findIndex((l) => l.id === layerId)
  const layer = doc.layers[index]
  if (!layer) throw new Error(`없는 레이어: ${layerId}`)
  if (layer.kind !== 'rig-part') throw new Error(`${layer.name}은(는) 부위 레이어가 아닙니다`)
  return { index, layer }
}

/** The first rig layer of a document, or null. */
export function findRigLayer(doc: PixelDocument): RigPartLayer | null {
  return doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part') ?? null
}

function layerChange(doc: PixelDocument, index: number, after: RigPartLayer): EditChange[] {
  if (same(doc.layers[index], after)) return []
  const change: ValueChange = { type: 'value', path: ['layers', index], before: json(doc.layers[index]), after: json(after) }
  return [change]
}

function partOf(layer: RigPartLayer, partId: string): RigPart {
  const part = layer.parts.find((p) => p.id === partId)
  if (!part) throw new Error(`없는 부위: ${partId}`)
  return part
}

function shapeOf(layer: RigPartLayer, shapeId: string): RigShape {
  const shape = layer.shapes.find((s) => s.id === shapeId)
  if (!shape) throw new Error(`없는 모양: ${shapeId}`)
  return shape
}

/** Cut numbers (1-based, document order) that place a shape, for plain reasons (「컷 3, 5가 쓰고 있습니다」). */
export function cutsUsingShape(doc: PixelDocument, layer: RigPartLayer, shapeId: string): string[] {
  return doc.frames.filter((f) => (layer.frames[f.id] ?? []).some((p) => p.shapeId === shapeId)).map((f) => f.id)
}

export function cutNumbers(doc: PixelDocument, cutIds: string[]): string {
  return cutIds.map((id) => doc.frames.findIndex((f) => f.id === id) + 1).sort((a, b) => a - b).join(', ')
}

/** A cell offset turned by a shape's angle (degrees, + = counter-clockwise on screen, y down), rounded to cells. */
export function turnOffset(d: Point, angle: number | null | undefined): Point {
  if (!angle) return d
  const r = (angle * Math.PI) / 180
  const x = d.x * Math.cos(r) + d.y * Math.sin(r)
  const y = -d.x * Math.sin(r) + d.y * Math.cos(r)
  return { x: Math.round(x), y: Math.round(y) }
}

/**
 * Places that follow their parent (`offset` set) recomputed in every cut, parents first:
 * x, y = parent's x, y + parent shape's anchors[part] − this shape's pivot + offset.
 */
export function placeRelative(layer: RigPartLayer): RigPartLayer {
  const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
  const parentOf = new Map(layer.parts.map((p) => [p.id, p.parent]))
  const depth = (id: string): number => {
    let n = 0
    for (let at = parentOf.get(id); at; at = parentOf.get(at)) n++
    return n
  }
  const frames: Record<string, RigPlacement[]> = {}
  for (const [cut, list] of Object.entries(layer.frames)) {
    const byPart = new Map(list.map((p) => [p.partId, { ...p }]))
    for (const p of [...byPart.values()].sort((a, b) => depth(a.partId) - depth(b.partId))) {
      if (!p.offset) continue
      const parentId = parentOf.get(p.partId)
      const parent = parentId ? byPart.get(parentId) : undefined
      const hang = parent ? shapes.get(parent.shapeId)?.anchors?.[p.partId] : undefined
      const pivot = shapes.get(p.shapeId)?.pivot
      if (!parent || !hang || !pivot) continue
      p.x = parent.x + hang.x - pivot.x + p.offset.x
      p.y = parent.y + hang.y - pivot.y + p.offset.y
    }
    frames[cut] = list.map((p) => byPart.get(p.partId) ?? p)
  }
  return { ...layer, frames }
}

/** The part and its descendants. */
function withChildren(layer: RigPartLayer, partId: string): Set<string> {
  const out = new Set([partId])
  let grew = true
  while (grew) {
    grew = false
    for (const p of layer.parts) {
      if (p.parent && out.has(p.parent) && !out.has(p.id)) {
        out.add(p.id)
        grew = true
      }
    }
  }
  return out
}

/** Posed cuts that show any of these parts become 「자세를 다시 지어야 함」. */
function markRebuild(layer: RigPartLayer, parts: Set<string>): RigPartLayer {
  const posed = Object.keys(layer.poses ?? {}).filter((cut) => (layer.frames[cut] ?? []).some((p) => parts.has(p.partId)))
  if (posed.length === 0) return layer
  return { ...layer, needsRebuild: [...new Set([...(layer.needsRebuild ?? []), ...posed])] }
}

// ── 앵커, 기준점, 앞뒤 순서 ──────────────────────────────────

/**
 * Moves a part's anchor (where it hangs on its parent) or pivot (where it turns), in setup canvas cells. Pixels
 * stay; only coordinates move: the parent's shapes' `anchors[part]` (anchor) or the part's shapes' `pivot`
 * (pivot), turned by each shape's angle. Following places are recomputed; posed cuts are marked for rebuilding.
 */
export function setPartPoint(doc: PixelDocument, layerId: string, partId: string, which: 'anchor' | 'pivot', edit: { before: Point; after: Point; keepDrawn?: boolean }): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  if (samePoint(edit.before, edit.after)) {
    movedPoint(layer, partId, which, edit)
    return []
  }
  return layerChange(doc, index, movedPoint(layer, partId, which, edit))
}

/**
 * W70b 붙는 점 하나로: a part whose pivot sits on its anchor shows one point; moving it moves both in one edit. The
 * anchor moves first (which can carry the pivot along with the drawing), then the pivot goes to the same cell.
 */
export function setPartJoinedPoint(doc: PixelDocument, layerId: string, partId: string, edit: {
  before: Point; after: Point; keepDrawn?: boolean; syncJoint?: boolean
}): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  const part = partOf(layer, partId)
  if (!samePoint(part.pivot, part.anchor)) throw new Error(`부위 ${part.name}의 도는 점이 붙는 점과 달라 함께 옮길 수 없습니다`)
  if (samePoint(edit.before, edit.after)) return []
  const anchored = movedPoint(layer, partId, 'anchor', edit)
  const pivot = partOf(anchored, partId).pivot
  let next = anchored
  if (!samePoint(pivot, edit.after)) {
    next = movedPoint(anchored, partId, 'pivot', { before: pivot, after: edit.after })
  } else if (edit.keepDrawn) {
    // A replayed motion keeps the drawing and changes the cell its shapes turn about.
    const d = { x: edit.after.x - edit.before.x, y: edit.after.y - edit.before.y }
    const shapes = anchored.shapes.map((sh) => {
      if (sh.partId !== partId || !sh.pivot) return sh
      const t = turnOffset(d, sh.angle)
      return { ...sh, pivot: { x: sh.pivot.x + t.x, y: sh.pivot.y + t.y } }
    })
    next = { ...anchored, shapes, frames: layer.frames }
  }
  // 08 checks use the primary bone even when this part is placed directly on the canvas.
  if (!edit.syncJoint || !layer.skeleton || !next.skeleton) return layerChange(doc, index, next)
  const before = layer.skeleton.bones.find((bone) => bone.id === part.joint)
  const joint = next.skeleton.bones.find((bone) => bone.id === part.joint)
  if (!before || !joint) return layerChange(doc, index, next)
  const pivots = samePoint(joint.pivot, edit.after) ? undefined : { [joint.id]: { before: joint.pivot, after: edit.after } }
  const ends: NonNullable<JointEdits['ends']> = {}
  // Follow the contact joint of this chain only, and only if its end was joined before the edit.
  for (const [name, chain] of Object.entries(layer.skeleton.ik)) {
    if (chain.bones[1] !== before.parent || !samePoint(chain.end, before.pivot)) continue
    const end = next.skeleton.ik[name].end
    if (!samePoint(end, edit.after)) ends[name] = { before: end, after: edit.after }
  }
  const originalTip = layer.skeleton.tips[before.id]
  const tip = next.skeleton.tips[joint.id]
  const tips: NonNullable<JointEdits['tips']> = {}
  if (originalTip && tip) {
    // A tip belongs to its named bone. Keep its offset from the pivot before any placement moved.
    const after = { x: originalTip.x + edit.after.x - before.pivot.x, y: originalTip.y + edit.after.y - before.pivot.y }
    if (!samePoint(tip, after)) tips[joint.id] = { before: tip, after }
  }
  if (pivots || Object.keys(ends).length || Object.keys(tips).length) next = withJointEdits(doc, next, { pivots, ends, tips })
  return layerChange(doc, index, next)
}

function movedPoint(layer: RigPartLayer, partId: string, which: 'anchor' | 'pivot', edit: { before: Point; after: Point; keepDrawn?: boolean }): RigPartLayer {
  const part = partOf(layer, partId)
  if (!samePoint(part[which], edit.before)) throw new Error(`부위 ${part.name}의 지금 ${which === 'anchor' ? '앵커가' : '기준점이'} before와 다릅니다 (지금 ${part[which].x}, ${part[which].y})`)
  if (samePoint(edit.before, edit.after)) return layer
  const d = { x: edit.after.x - edit.before.x, y: edit.after.y - edit.before.y }
  const owners = which === 'anchor' ? new Set(part.parent ? [part.parent] : []) : new Set([partId])
  const shapes = layer.shapes.map((s) => {
    if (!owners.has(s.partId)) return s
    const t = turnOffset(d, s.angle)
    if (which === 'pivot') return s.pivot ? { ...s, pivot: { x: s.pivot.x + t.x, y: s.pivot.y + t.y } } : s
    const at = s.anchors?.[partId]
    if (!at) return s
    return { ...s, anchors: { ...s.anchors, [partId]: { x: at.x + t.x, y: at.y + t.y } } }
  })
  const parts = layer.parts.map((p) => (p.id === partId ? { ...p, [which]: { ...edit.after } } : p))
  const placed = placeRelative({ ...layer, parts, shapes })
  const next = which === 'anchor' ? followHang(layer, placed, partId, d, edit.keepDrawn === true) : placed
  return markRebuild(next, withChildren(layer, partId))
}

/**
 * A moved anchor carries the parts that hang from it: their drawings move by `d` in every cut that follows the parent,
 * so their pivots (the cells they turn about) and their bones move with them. A part that is placed on the canvas in
 * every cut stays where it is and only its anchor changes.
 */
function followHang(before: RigPartLayer, after: RigPartLayer, partId: string, d: Point, keepDrawn: boolean): RigPartLayer {
  const family = withChildren(before, partId)
  const moved = new Set([...family].filter((id) => Object.entries(after.frames).some(([cut, list]) => {
    const now = list.find((p) => p.partId === id)
    const was = before.frames[cut]?.find((p) => p.partId === id)
    return !!now && !!was && (now.x !== was.x || now.y !== was.y)
  })))
  if (!moved.size) return after
  const shift = (p: Point): Point => ({ x: p.x + d.x, y: p.y + d.y })
  const parts = after.parts.map((p) => !moved.has(p.id) ? p : { ...p, pivot: shift(p.pivot), anchor: p.id === partId ? p.anchor : shift(p.anchor) })
  const skeleton = after.skeleton
  if (!skeleton) return { ...after, parts }
  const bones = new Set(skeleton.bones.filter((b) => moved.has(b.partId)).map((b) => b.id))
  const shiftIn = (points: Record<string, Point>) => Object.fromEntries(Object.entries(points).map(([id, p]) => [id, bones.has(id) ? shift(p) : p]))
  // A replayed cut has an existing drawing. Keep its position and absorb the anchor edit in the hanging part's offset.
  const parentId = before.parts.find((p) => p.id === partId)?.parent
  const frames = keepDrawn ? Object.fromEntries(Object.entries(before.frames).map(([cut, list]) => [cut, list.map((place) => {
    if (place.partId !== partId || !place.offset) return place
    const parent = list.find((p) => p.partId === parentId)
    const angle = before.shapes.find((shape) => shape.id === parent?.shapeId)?.angle
    if (!parent) return place
    const t = turnOffset(d, angle)
    return { ...place, offset: { x: place.offset.x - t.x, y: place.offset.y - t.y } }
  })])) : after.frames
  return keepPlaces(before, {
    ...after, parts, frames,
    skeleton: {
      ...skeleton,
      bones: skeleton.bones.map((b) => bones.has(b.id) ? { ...b, pivot: shift(b.pivot) } : b),
      ik: Object.fromEntries(Object.entries(skeleton.ik).map(([name, chain]) => [name, bones.has(chain.bones[1]) ? { ...chain, end: shift(chain.end) } : chain])),
      tips: shiftIn(skeleton.tips),
      rest: skeleton.rest ? { pivots: shiftIn(skeleton.rest.pivots), ends: shiftIn(skeleton.rest.ends) } : null
    }
  })
}

/**
 * After bones moved under a moved anchor, each posed cut's `move` is corrected so that a rebuild puts every part where
 * the cut shows it now: a part placed on the canvas in that cut (or hung on a hidden parent) keeps its cell, a part
 * that followed the anchor lands on its new cell. A bone turned by IK may still turn differently; only places are kept.
 */
function keepPlaces(before: RigPartLayer, after: RigPartLayer): RigPartLayer {
  const old = before.skeleton
  const now = after.skeleton
  if (!old || !now || !after.poses) return after
  const jointOf = (partId: string): string | undefined =>
    after.parts.find((p) => p.id === partId)?.joint ?? now.bones.find((b) => b.partId === partId)?.id
  const poses = { ...after.poses }
  for (const [cut, pose] of Object.entries(after.poses)) {
    const was = solveSkeleton(old, pose)
    const targets = new Map<string, Point>()
    for (const placed of after.frames[cut] ?? []) {
      const prior = before.frames[cut]?.find((p) => p.partId === placed.partId)
      const joint = jointOf(placed.partId)
      const solved = joint ? was.get(joint) : undefined
      if (!prior || !joint || !solved) continue
      const cell = solvedCell(solved)
      targets.set(joint, { x: cell.x + placed.x - prior.x, y: cell.y + placed.y - prior.y })
    }
    let next = pose
    for (const bone of now.bones) {
      const target = targets.get(bone.id)
      const solved = target && solveSkeleton(now, next).get(bone.id)
      if (!target || !solved) continue
      const cell = solvedCell(solved)
      if (cell.x === target.x && cell.y === target.y) continue
      const current = next.move[bone.id] ?? { x: 0, y: 0 }
      const moved = { x: current.x + target.x - cell.x, y: current.y + target.y - cell.y }
      const move = { ...next.move, [bone.id]: moved }
      if (moved.x === 0 && moved.y === 0) delete move[bone.id]
      next = { ...next, move }
    }
    poses[cut] = next
  }
  return { ...after, poses }
}

/** Moves a part in the default back-to-front order (index in `parts`). Every cut follows; per-cut `z` stays. */
export function setPartOrder(doc: PixelDocument, layerId: string, partId: string, edit: { before: number; after: number }): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  const at = layer.parts.findIndex((p) => p.id === partId)
  if (at < 0) throw new Error(`없는 부위: ${partId}`)
  if (at !== edit.before) throw new Error(`부위의 지금 순서가 before와 다릅니다 (지금 ${at})`)
  if (!Number.isInteger(edit.after) || edit.after < 0 || edit.after >= layer.parts.length) throw new Error(`순서는 0–${layer.parts.length - 1} 사이입니다`)
  if (at === edit.after) return []
  const parts = layer.parts.filter((p) => p.id !== partId)
  parts.splice(edit.after, 0, layer.parts[at])
  return layerChange(doc, index, markRebuild({ ...layer, parts }, new Set([partId])))
}

/** Reorder what is visible in a cut. Keeping z and pose.order together makes a later rebuild retain the edit. */
export function reorderParts(doc: PixelDocument, layerId: string, frameId: string, partId: string, to: number, scope: 'frame' | 'all', reconstructed = false, motion = false): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  if (!doc.frames.some((f) => f.id === frameId)) throw new Error(`없는 컷: ${frameId}`)
  partOf(layer, partId)
  const oldIds = layer.parts.map((p) => p.id)
  const shown = rigDrawOrder(oldIds, layer.frames[frameId] ?? [])
  const from = shown.findIndex((p) => p.partId === partId)
  if (from < 0) throw new Error('이 컷에 없는 부위입니다')
  if (!Number.isInteger(to) || to < 0 || to >= shown.length) throw new Error('이 컷의 부위 순서 밖입니다')
  if (to === from) return []
  const targetId = shown[to].partId
  const after = to > from
  const parts = [...layer.parts]
  if (scope === 'all') {
    const at = parts.findIndex((p) => p.id === partId)
    const [moved] = parts.splice(at, 1)
    const target = parts.findIndex((p) => p.id === targetId)
    parts.splice(target + (after ? 1 : 0), 0, moved)
  }
  const ids = parts.map((p) => p.id)
  const frames = { ...layer.frames }
  const poses = layer.poses || motion ? { ...layer.poses } : undefined
  for (const [cut, list] of Object.entries(layer.frames)) {
    if (scope === 'frame' && cut !== frameId) continue
    const ordered = rigDrawOrder(oldIds, list)
    const at = ordered.findIndex((p) => p.partId === partId)
    if (at >= 0 && ordered.some((p) => p.partId === targetId)) {
      const [moved] = ordered.splice(at, 1)
      const target = ordered.findIndex((p) => p.partId === targetId)
      ordered.splice(target + (after ? 1 : 0), 0, moved)
    }
    const ranks = new Map(ordered.map((p, i) => [p.partId, i]))
    // Use the default positions of the present parts, so absent parts do not cause spurious overrides.
    const defaultPresent = ids.filter((id) => ranks.has(id))
    frames[cut] = list.map((p) => ({ ...p, z: ids.indexOf(defaultPresent[ranks.get(p.partId)!]) - ids.indexOf(p.partId) }))
    if (poses && (poses[cut] || motion)) {
      const pose = poses[cut] ?? { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
      // Reconstructed plans store offsets; ordinary rig plans sort slots by the values themselves.
      const order = reconstructed
        ? { ...pose.order, ...Object.fromEntries(frames[cut].map((p) => [p.partId, p.z])) }
        : { ...pose.order, ...Object.fromEntries(ids.map((id, i) => [id, defaultPresent.includes(id) ? ids.indexOf(defaultPresent[ranks.get(id)!]) : i])) }
      poses[cut] = { ...pose, order }
    }
  }
  return layerChange(doc, index, { ...layer, parts, frames, ...(poses ? { poses } : {}) })
}

/**
 * A cut's placements with the z the rig build gives for an ordinary plan's absolute `order`
 * (python/rig_ops.py: rank by order then slot position, minus the slot position; `slotIds` from `rigSlotIds`, so a
 * hidden slot counts as it does there).
 */
export function plannedPlacements<P extends { partId: string; z: number }>(slotIds: string[], placements: P[], order: Record<string, number>): P[] {
  const ranked = [...slotIds].sort((a, b) => (order[a] ?? 0) - (order[b] ?? 0) || slotIds.indexOf(a) - slotIds.indexOf(b))
  return placements.map((p) => ({ ...p, z: ranked.indexOf(p.partId) - slotIds.indexOf(p.partId) }))
}

/**
 * Remove only this cut's order overrides. A motion cut whose ordinary plan gave it its own depth order
 * (`planOrder`, e.g. the far arm behind the body) goes back to that order instead of the 06 order.
 */
export function resetFrameOrder(doc: PixelDocument, layerId: string, frameId: string, reconstructed = false, planOrder: Record<string, number> = {}): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  if (!doc.frames.some((f) => f.id === frameId)) throw new Error(`없는 컷: ${frameId}`)
  const planned = !reconstructed && Object.keys(planOrder).length > 0
  const placements = layer.frames[frameId] ?? []
  const frames = { ...layer.frames, [frameId]: planned ? plannedPlacements(rigSlotIds(layer), placements, planOrder) : placements.map((p) => ({ ...p, z: 0 })) }
  // Ordinary plans use order as absolute priorities, not offsets. Preserve the current
  // default part order even when it differs from the original rig's layer numbers.
  const order = planned ? { ...planOrder } : reconstructed ? {} : Object.fromEntries(layer.parts.map((p, i) => [p.id, i]))
  const poses = layer.poses?.[frameId] ? { ...layer.poses, [frameId]: { ...layer.poses[frameId], order } } : layer.poses
  return layerChange(doc, index, { ...layer, frames, ...(poses ? { poses } : {}) })
}

/** Which ramps a part may use. */
export function setPartRamps(doc: PixelDocument, layerId: string, partId: string, ramps: string[]): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  partOf(layer, partId)
  const known = new Set((doc.ramps ?? []).map((r) => r.name))
  const unknown = ramps.filter((r) => !known.has(r))
  if (unknown.length > 0) throw new Error(`없는 램프: ${unknown.join(', ')}`)
  const parts = layer.parts.map((p) => (p.id === partId ? { ...p, ramps: [...ramps] } : p))
  return layerChange(doc, index, { ...layer, parts })
}

// ── 한 컷의 자리 ─────────────────────────────────────────────

export interface PlacementValue {
  shapeId: string
  x: number
  y: number
  z: number
}

/** One part in one cut: shape, place and front/back. null removes the part from the cut (or adds it). A hand
 * placement is absolute: it no longer follows the parent. */
export function setPlacement(doc: PixelDocument, layerId: string, frameId: string, partId: string, edit: { before: PlacementValue | null; after: PlacementValue | null }): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  if (!doc.frames.some((f) => f.id === frameId)) throw new Error(`없는 컷: ${frameId}`)
  partOf(layer, partId)
  const list = layer.frames[frameId] ?? []
  const now = list.find((p) => p.partId === partId) ?? null
  const nowValue = now ? { shapeId: now.shapeId, x: now.x, y: now.y, z: now.z } : null
  if (!same(nowValue, edit.before)) throw new Error('이 컷에서 부위의 지금 자리가 before와 다릅니다')
  if (edit.after && shapeOf(layer, edit.after.shapeId).partId !== partId) throw new Error(`모양 ${edit.after.shapeId}는 이 부위의 모양이 아닙니다`)
  if (same(edit.before, edit.after)) return []
  const after: RigPlacement | null = edit.after ? { partId, ...edit.after, swap: now?.swap ?? {} } : null
  const nextList = after === null ? list.filter((p) => p.partId !== partId) : now ? list.map((p) => (p.partId === partId ? after : p)) : [...list, after]
  return layerChange(doc, index, placeRelative({ ...layer, frames: { ...layer.frames, [frameId]: nextList } }))
}

// ── 모양 칠하기 ──────────────────────────────────────────────

export interface ShapeCell {
  x: number
  y: number
  before: string | null
  after: string | null
}

export interface SetupGuideState {
  stageId: string
  appliedGuideHash: string | null
}

export function rigGuideHash(layer: RigPartLayer): string | null {
  return partGuideHash(layer.guides, rigSlotIds(layer))
}

export function setupGuideState(stageId: string, pose?: object): SetupGuideState {
  const hash = pose && 'appliedGuideHash' in pose ? pose.appliedGuideHash : null
  return { stageId, appliedGuideHash: typeof hash === 'string' ? hash : null }
}

export function assertAppliedRigGuides(layer: RigPartLayer, state?: SetupGuideState): void {
  if (state?.stageId === '06-parts' && rigGuideHash(layer) !== state.appliedGuideHash) {
    throw new Error('울타리 바뀜 · 울타리로 다시 잘라 주세요')
  }
}

/**
 * Cells that front parts cover, in shape-image coordinates. Empty cells count too.
 */
export async function hiddenCells(
  doc: PixelDocument, ctx: MethodContext, layer: RigPartLayer, frameId: string, shapeId: string,
  useGuides = frameId === doc.frames[0]?.id
): Promise<Set<string>> {
  const order = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? [])
  const at = order.findIndex((p) => p.shapeId === shapeId)
  const out = new Set<string>()
  if (at < 0) return out
  const own = order[at]
  const cover = blankImage(doc.width, doc.height)
  for (const p of order.slice(at + 1)) paste(cover, decodePng(await ctx.blobs.get(shapeOf(layer, p.shapeId).image)), p.x, p.y)
  const guides = useGuides ? buildGuideCutInput(layer.guides, rigSlotIds(layer)) : undefined
  const spans = hiddenGuideSpans(guides, order.map(({ partId }) => partId), own.partId,
    (_id, x, y) => x < doc.width && y < doc.height && pixelAt(cover, x, y) !== null)
  if (spans) {
    for (const [y, x0, x1] of spans) for (let x = x0; x <= x1; x++) out.add(`${x - own.x},${y - own.y}`)
    return out
  }
  const shape = decodePng(await ctx.blobs.get(shapeOf(layer, shapeId).image))
  for (let y = 0; y < shape.height; y++) {
    for (let x = 0; x < shape.width; x++) {
      const cx = own.x + x
      const cy = own.y + y
      const inside = cx >= 0 && cy >= 0 && cx < doc.width && cy < doc.height
      if (inside ? pixelAt(cover, cx, cy) !== null : !guides) out.add(`${x},${y}`)
    }
  }
  return out
}

/** Carry forward the current cleanup on every cut that uses the painted shape. An exposed stroke wins over cleanup. */
async function keepCleanupAfterPaint(
  ctx: MethodContext, before: RigPartLayer, after: RigPartLayer, shapeId: string, image: Rgba, cells: ShapeCell[]
): Promise<void> {
  if (!before.cutCleanup) return
  const parts = before.parts.map(({ id }) => id)
  const body = new Set(before.parts.filter(({ role }) => role !== 'fx').map(({ id }) => id))
  if (!body.has(shapeOf(before, shapeId).partId)) return
  const changed = new Set(cells.filter(({ x, y, before }) => pixelAt(image, x, y) !== before).map(({ x, y }) => `${x},${y}`))
  const images = new Map([[shapeId, image]])
  const patches = { ...before.cutCleanup }
  for (const [id, placements] of Object.entries(after.frames)) {
    const painted = placements.filter((p) => p.shapeId === shapeId)
    if (!painted.length) continue
    const cleanup = currentCutCleanup(before, id)
    if (!cleanup) continue
    const inFront = rigDrawOrder(parts, placements.filter((p) => body.has(p.partId))).reverse()
    const isStroke = (p: RigPlacement, x: number, y: number) =>
      p.shapeId === shapeId && changed.has(`${x - p.x},${y - p.y}`)
    const remaining: RigCutCleanup['cells'] = []
    for (const cell of cleanup.cells) {
      const { x, y } = cell
      if (!painted.some((p) => isStroke(p, x, y))) {
        remaining.push(cell)
        continue
      }
      // A stroke counts as visible if the shape owns this cell before or after the edit, including erases.
      for (const p of inFront) {
        if (isStroke(p, x, y)) break
        let tile = images.get(p.shapeId)
        if (!tile) {
          tile = decodePng(await ctx.blobs.get(shapeOf(before, p.shapeId).image))
          images.set(p.shapeId, tile)
        }
        const dx = x - p.x, dy = y - p.y
        if (dx < 0 || dy < 0 || dx >= tile.width || dy >= tile.height || pixelAt(tile, dx, dy) === null) continue
        remaining.push(cell)
        break
      }
    }
    patches[id] = { source: cutCleanupSource(after, id), cells: remaining }
  }
  after.cutCleanup = patches
}

/**
 * Paints cells of one shape (shape-image cells). `setup` (06): only hidden cells may change, so the composite stays
 * the same; the shape's hidden state becomes `hand`. `motion`: any cell; the shape becomes `touched` and every cut
 * that uses it changes with it.
 */
export async function paintShape(
  doc: PixelDocument,
  ctx: MethodContext,
  layerId: string,
  shapeId: string,
  cells: ShapeCell[],
  opts: { mode: 'setup' | 'motion'; setupFrameId?: string; growOutline?: boolean; dither?: true; guideState?: SetupGuideState }
): Promise<EditChange[]> {
  const { index, layer } = rigLayerAt(doc, layerId)
  const shape = shapeOf(layer, shapeId)
  if (cells.length === 0) throw new Error('칠할 칸이 없습니다')
  const frameId = opts.setupFrameId ?? doc.frames[0].id
  const useGuides = opts.mode === 'setup' && frameId === doc.frames[0]?.id &&
    (opts.guideState?.stageId ?? '06-parts') === '06-parts'
  if (useGuides) assertAppliedRigGuides(layer, opts.guideState)
  const guided = useGuides && layer.guides?.groups.some(({ parts }) => parts.includes(shape.partId))
  const palette = new Set(doc.palette)
  const outside = cells.filter((c) => c.after !== null && !palette.has(c.after))
  if (outside.length > 0) throw new Error(`팔레트 밖 색은 쓸 수 없습니다: ${[...new Set(outside.map((c) => c.after))].join(', ')}`)
  const image = decodePng(await ctx.blobs.get(shape.image))
  const border = opts.mode === 'motion' && opts.growOutline ? 1 : 0
  const inside = (x: number, y: number, pad: number) => x >= -pad && y >= -pad && x < image.width + pad && y < image.height + pad
  const off = guided ? [] : cells.filter(({ x, y }) => !inside(x, y, border))
  if (off.length > 0) throw new Error(`모양 그림 밖 칸입니다: ${off.slice(0, 4).map((c) => `(${c.x}, ${c.y})`).join(', ')}`)
  const current = (x: number, y: number) => inside(x, y, 0) ? pixelAt(image, x, y) : null
  const wrong = cells.filter((c) => current(c.x, c.y) !== c.before)
  if (wrong.length > 0) throw new CellsChangedError(`칸의 지금 색이 before와 달라 아무것도 바꾸지 않았습니다: ${wrong.slice(0, 6).map((c) => `(${c.x}, ${c.y}) 지금 ${current(c.x, c.y) ?? '투명'}`).join(', ')}`)
  if (opts.mode === 'setup') {
    const hidden = await hiddenCells(doc, ctx, layer, frameId, shapeId, useGuides)
    const visible = cells.filter((c) => c.before !== c.after && !hidden.has(`${c.x},${c.y}`))
    // W70b 20번: named as picture cells, as the cell readout under the canvas shows them.
    const at = layer.frames[frameId]?.find((p) => p.shapeId === shapeId) ?? { x: 0, y: 0 }
    const reason = guided ? '울타리 안의 가려진 픽셀만 바꿀 수 있습니다' : '보이는 칸이라 부위 단계에서 바꿀 수 없습니다(합친 그림이 달라짐)'
    if (visible.length > 0) throw new Error(`픽셀 ${visible.slice(0, 4).map((c) => `(${c.x + at.x}, ${c.y + at.y})`).join(', ')}: ${reason}`)
  }
  const edits = guided ? cells.filter(({ x, y, after }) => inside(x, y, 0) || after !== null) : cells
  if (!edits.length) return []
  let grown = { image, dx: 0, dy: 0 }
  if (guided || border) {
    let left = 0, top = 0, right = image.width - 1, bottom = image.height - 1
    for (const { x, y } of edits) {
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
    grown = grow(image, left, top, right, bottom)
  }
  const { dx, dy } = grown
  const shifted = edits.map((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))
  for (const c of shifted) setPixel(grown.image, c.x, c.y, c.after)
  const ref = await ctx.blobs.put(encodePng(grown.image), 'png')
  const nextShape: RigShape = { ...shape, image: ref }
  const dither = editedDither(shape.dither, shifted, opts.dither, dx, dy)
  if (dither) nextShape.dither = dither
  else delete nextShape.dither
  let frames = layer.frames
  if (dx || dy) {
    nextShape.grown = grownBy(shape, dx, dy)
    nextShape.pivot = shiftPoint(shape.pivot, dx, dy)
    if (shape.anchors) nextShape.anchors = Object.fromEntries(Object.entries(shape.anchors).map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }]))
    frames = Object.fromEntries(Object.entries(layer.frames).map(([id, placements]) =>
      [id, placements.map((p) => p.shapeId === shapeId ? { ...p, x: p.x - dx, y: p.y - dy } : p)]))
  }
  if (opts.mode === 'motion') nextShape.touched = true
  if (opts.mode === 'setup' && shape.hidden) nextShape.hidden = { ...shape.hidden, state: 'hand' }
  const shapes = layer.shapes.map((s) => (s.id === shapeId ? nextShape : s))
  const next = { ...layer, shapes, frames }
  if (opts.mode === 'motion') await keepCleanupAfterPaint(ctx, layer, next, shapeId, grown.image, shifted)
  return layerChange(doc, index, next)
}

// ── 칸 옮기기 (06) ───────────────────────────────────────────

function grow(image: Rgba, minX: number, minY: number, maxX: number, maxY: number): { image: Rgba; dx: number; dy: number } {
  const x0 = Math.min(0, minX)
  const y0 = Math.min(0, minY)
  const x1 = Math.max(image.width - 1, maxX)
  const y1 = Math.max(image.height - 1, maxY)
  if (x0 === 0 && y0 === 0 && x1 === image.width - 1 && y1 === image.height - 1) return { image, dx: 0, dy: 0 }
  const out = blankImage(x1 - x0 + 1, y1 - y0 + 1)
  paste(out, image, -x0, -y0)
  return { image: out, dx: -x0, dy: -y0 }
}

const shiftPoint = (p: Point | undefined, dx: number, dy: number): Point | undefined => (p ? { x: p.x + dx, y: p.y + dy } : p)
/** RigShape.grown after the picture moved (dx, dy) inside the shape. */
const grownBy = (s: RigShape, dx: number, dy: number): Point => ({ x: (s.grown?.x ?? 0) + dx, y: (s.grown?.y ?? 0) + dy })

/**
 * Gives canvas cells of the setup picture to another part (06). Each cell leaves its `from` part's shape and joins
 * `to`'s shape (which grows when needed). Refused when the composite of the cut would change in any cell. The move
 * is also kept in `moves`, so cutting again applies it.
 */
export async function moveCells(
  doc: PixelDocument,
  ctx: MethodContext,
  layerId: string,
  frameId: string,
  to: string,
  cells: { x: number; y: number; from: string }[],
  guideState?: SetupGuideState
): Promise<EditChange[]> {
  const { index, layer } = rigLayerAt(doc, layerId)
  partOf(layer, to)
  if (cells.length === 0) throw new Error('옮길 칸이 없습니다')
  if (frameId === doc.frames[0]?.id && (guideState?.stageId ?? '06-parts') === '06-parts') {
    assertAppliedRigGuides(layer, guideState)
    const guides = buildGuideCutInput(layer.guides, rigSlotIds(layer))
    const blocked = guides && cells.find(({ x, y }) => partsAllowedByGuides(guides, [to], x, y).length === 0)
    if (blocked) throw new Error(`픽셀 (${blocked.x}, ${blocked.y})은(는) 받는 부위의 울타리 안에 있어야 합니다`)
  }
  const placements = layer.frames[frameId] ?? []
  const placed = (partId: string): RigPlacement => {
    const p = placements.find((q) => q.partId === partId)
    if (!p) throw new Error(`이 컷에 부위 ${partId}가 없습니다`)
    return p
  }
  const images = new Map<string, Rgba>()
  const imageOf = async (partId: string): Promise<Rgba> => {
    const known = images.get(partId)
    if (known) return known
    const image = decodePng(await ctx.blobs.get(shapeOf(layer, placed(partId).shapeId).image))
    images.set(partId, image)
    return image
  }
  const moved: { x: number; y: number; color: string; dither: boolean }[] = []
  for (const c of cells) {
    if (c.from === to) throw new Error(`칸 (${c.x}, ${c.y})는 이미 ${to}의 칸입니다`)
    const p = placed(c.from)
    const image = await imageOf(c.from)
    const lx = c.x - p.x
    const ly = c.y - p.y
    const color = lx >= 0 && ly >= 0 && lx < image.width && ly < image.height ? pixelAt(image, lx, ly) : null
    if (color === null) throw new Error(`칸 (${c.x}, ${c.y})는 ${c.from}에 칠해져 있지 않습니다`)
    setPixel(image, lx, ly, null)
    const dither = shapeOf(layer, p.shapeId).dither?.some(({ x, y }) => x === lx && y === ly) ?? false
    moved.push({ x: c.x, y: c.y, color, dither })
  }
  const target = placed(to)
  const grown = grow(await imageOf(to), Math.min(...moved.map((m) => m.x - target.x)), Math.min(...moved.map((m) => m.y - target.y)), Math.max(...moved.map((m) => m.x - target.x)), Math.max(...moved.map((m) => m.y - target.y)))
  for (const m of moved) setPixel(grown.image, m.x - target.x + grown.dx, m.y - target.y + grown.dy, m.color)
  images.set(to, grown.image)

  const refs = new Map<string, BlobRef>()
  for (const [partId, image] of images) refs.set(partId, await ctx.blobs.put(encodePng(image), 'png'))
  const shapes = layer.shapes.map((s) => {
    const owner = [...refs.keys()].find((partId) => placed(partId).shapeId === s.id)
    if (!owner) return s
    const ref = refs.get(owner)
    if (!ref) return s
    const next = { ...s, image: ref }
    if (owner === to) {
      const { dx, dy } = grown
      const edits = moved.map((m) => ({
        x: m.x - target.x + dx, y: m.y - target.y + dy, before: null, after: m.color, dither: m.dither
      }))
      const kept = editedDither(s.dither, edits, false, dx, dy)
      const marks = edits.filter((m) => m.dither)
      const dither = editedDither(kept, marks, marks.length > 0)
      if (dither) next.dither = dither
      else delete next.dither
      if (dx || dy) {
        next.grown = grownBy(s, dx, dy)
        next.pivot = shiftPoint(s.pivot, dx, dy)
        if (s.anchors) next.anchors = Object.fromEntries(Object.entries(s.anchors).map(([k, v]) => [k, { x: v.x + dx, y: v.y + dy }]))
      }
    } else if (s.dither) {
      const p = placed(owner)
      const cleared = cells.filter((c) => c.from === owner).map((c) => ({ x: c.x - p.x, y: c.y - p.y, before: null, after: null }))
      const dither = editedDither(s.dither, cleared, false)
      if (dither) next.dither = dither
      else delete next.dither
    }
    return next
  })
  const frames = { ...layer.frames }
  if (grown.dx !== 0 || grown.dy !== 0) {
    for (const [cut, list] of Object.entries(frames)) {
      frames[cut] = list.map((p) => (p.shapeId === target.shapeId ? { ...p, x: p.x - grown.dx, y: p.y - grown.dy } : p))
    }
  }
  const moves = [...(layer.moves ?? []), { part: to, cells: cells.map((c): [number, number] => [c.x, c.y]) }]
  const next: RigPartLayer = { ...layer, shapes, frames, moves }
  const after: PixelDocument = { ...doc, layers: doc.layers.map((l, i) => (i === index ? next : l)) }
  const a = await renderFrame(doc, ctx, frameId, BODY_KINDS)
  const b = await renderFrame(after, ctx, frameId, BODY_KINDS)
  if (Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)) !== 0) throw new Error('칸을 옮기면 합친 그림이 달라져 옮기지 않았습니다(받는 부위가 다른 부위 뒤에 가려짐)')
  return layerChange(doc, index, next)
}

// ── 모양 목록 ────────────────────────────────────────────────

/** A copy of a shape under a new id (`<part>.<name>`), made by hand: no angle, not touched. */
export function duplicateShape(doc: PixelDocument, layerId: string, shapeId: string, name: string): { changes: EditChange[]; shapeId: string } {
  const { index, layer } = rigLayerAt(doc, layerId)
  const shape = shapeOf(layer, shapeId)
  const clean = name.trim()
  if (!SHAPE_NAME.test(clean)) throw new Error('모양 이름은 영어 소문자, 숫자, _로 32자까지입니다')
  const id = `${shape.partId}.${clean}`
  if (layer.shapes.some((s) => s.id === id)) throw new Error(`이미 있는 모양 이름입니다: ${clean}`)
  const copy: RigShape = { ...structuredClone(shape), id, name: clean, angle: null }
  delete copy.touched
  delete copy.hidden
  return { changes: layerChange(doc, index, { ...layer, shapes: [...layer.shapes, copy] }), shapeId: id }
}

/** Shown name only; the id stays, so placements keep pointing at it. */
export function renameShape(doc: PixelDocument, layerId: string, shapeId: string, name: string): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  shapeOf(layer, shapeId)
  const clean = name.trim()
  if (!clean) throw new Error('모양 이름이 비어 있습니다')
  return layerChange(doc, index, { ...layer, shapes: layer.shapes.map((s) => (s.id === shapeId ? { ...s, name: clean } : s)) })
}

/** Why a shape cannot be deleted, or null. */
export function shapeDeleteBlocker(doc: PixelDocument, layer: RigPartLayer, shapeId: string): string | null {
  const used = cutsUsingShape(doc, layer, shapeId)
  if (used.length > 0) return `이 모양을 쓰는 컷이 있습니다(컷 ${cutNumbers(doc, used)})`
  if (layer.parts.some((p) => p.baseShape === shapeId)) return '부위의 기준 모양입니다'
  return null
}

export function deleteShape(doc: PixelDocument, layerId: string, shapeId: string): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  shapeOf(layer, shapeId)
  const blocker = shapeDeleteBlocker(doc, layer, shapeId)
  if (blocker) throw new Error(`모양을 지울 수 없습니다: ${blocker}`)
  return layerChange(doc, index, { ...layer, shapes: layer.shapes.filter((s) => s.id !== shapeId) })
}

// ── 05 관절 ──────────────────────────────────────────────────

export interface JointEdits {
  pivots?: Record<string, { before: Point; after: Point }>
  ends?: Record<string, { before: Point; after: Point }>
  tips?: Record<string, { before: Point; after: Point }>
}

/** Moves joints (bone pivots), IK ends and tip cells by name; every `before` must match. */
export function setJoints(doc: PixelDocument, layerId: string, edits: JointEdits): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  return layerChange(doc, index, withJointEdits(doc, layer, edits))
}

function withJointEdits(doc: PixelDocument, layer: RigPartLayer, edits: JointEdits): RigPartLayer {
  const skeleton = layer.skeleton
  if (!skeleton) throw new Error('이 레이어에는 관절이 없습니다')
  const wrong: string[] = []
  const check = (name: string, now: Point | undefined, before: Point): void => {
    if (!now) wrong.push(`${name}: 없는 이름`)
    else if (!samePoint(now, before)) wrong.push(`${name}: 지금 (${now.x}, ${now.y})`)
  }
  for (const [name, e] of Object.entries(edits.pivots ?? {})) check(name, skeleton.bones.find((b) => b.id === name)?.pivot, e.before)
  for (const [name, e] of Object.entries(edits.ends ?? {})) check(name, skeleton.ik[name]?.end, e.before)
  for (const [name, e] of Object.entries(edits.tips ?? {})) check(name, skeleton.tips[name], e.before)
  if (wrong.length > 0) throw new Error(`관절의 지금 칸이 before와 달라 아무것도 바꾸지 않았습니다: ${wrong.join(', ')}`)
  const outside = [...Object.values(edits.pivots ?? {}), ...Object.values(edits.ends ?? {}), ...Object.values(edits.tips ?? {})]
    .filter((e) => e.after.x < 0 || e.after.y < 0 || e.after.x >= doc.width || e.after.y >= doc.height)
  if (outside.length > 0) throw new Error('관절은 캔버스 안에 둡니다')
  const ik = { ...skeleton.ik }
  for (const [name, e] of Object.entries(edits.ends ?? {})) ik[name] = { ...ik[name], end: { ...e.after } }
  const next = {
    ...skeleton,
    bones: skeleton.bones.map((b) => (edits.pivots?.[b.id] ? { ...b, pivot: { ...edits.pivots[b.id].after } } : b)),
    ik,
    tips: { ...skeleton.tips, ...Object.fromEntries(Object.entries(edits.tips ?? {}).map(([k, e]) => [k, { ...e.after }])) }
  }
  return { ...layer, skeleton: next }
}

/**
 * W56b 「무기 더하기」·「무기 빼기」 (05): the skeleton with a weapon bone under a hand, or without it (the hand gets its
 * end cell back). Two- and four-legged rigs both: only a body with arm chains has hands to hold one.
 */
export function setWeaponBone(doc: PixelDocument, layerId: string, edit: { add: Pick<HeldItem, 'hand' | 'grip' | 'tip'> } | { remove: true; handEnd?: Point }): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  if (!layer.skeleton) throw new Error('이 레이어에는 관절이 없습니다')
  const skeleton = 'add' in edit ? addWeaponBone(layer.skeleton, edit.add) : removeWeaponBone(layer.skeleton, edit.handEnd)
  return layerChange(doc, index, { ...layer, skeleton })
}

/** One bone of `rig_set_skeleton`: its joint cell, its end cell when nothing hangs on it, and its side. */
export interface SkeletonBoneSpec {
  id: string
  parent: string | null
  pivot: Point
  tip?: Point
  side?: 'near' | 'far' | 'centre'
}

export interface SkeletonSpec {
  bones: SkeletonBoneSpec[]
  /** Two-bone legs: chain name → its upper and lower bone, end cell and bend side. */
  ik?: Record<string, { bones: [string, string]; end: Point; bend: 1 | -1 }>
}

const BONE_ID = /^[a-z][a-z0-9_]{0,39}$/
const sideWord = (id: string): 'near' | 'far' | null => (id.split('_').includes('near') ? 'near' : id.split('_').includes('far') ? 'far' : null)

/**
 * M12d (design-m12d 1-6): a 직접 구성 05 skeleton written whole, for a body the app has no template of (게, 문어).
 * Every cell on the canvas, parents first and one root; a pair bone says `near` or `far` in its name and its other
 * side differs by that word only (a leg drawn on one side is still `leg_near_up`, with no twin). A slot per bone, made anew.
 */
export function setSkeleton(doc: PixelDocument, layerId: string, spec: SkeletonSpec): EditChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  const old = layer.skeleton
  if (!old) throw new Error('이 레이어에는 관절이 없습니다')
  if (old.body !== 'custom') throw new Error('뼈 목록 쓰기는 직접 구성 몸의 관절 단계에서만 합니다. 두발과 네발은 rig_set_joints로 관절을 옮겨 주세요')
  const problems: string[] = []
  const inside = (p: Point) => Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < doc.width && p.y < doc.height
  const seen = new Set<string>()
  for (const bone of spec.bones) {
    if (!BONE_ID.test(bone.id)) problems.push(`${bone.id}: 뼈 id는 영어 소문자, 숫자, _로 씁니다`)
    if (seen.has(bone.id)) problems.push(`${bone.id}: 같은 id가 둘입니다`)
    if (bone.parent !== null && !seen.has(bone.parent)) problems.push(`${bone.id}: 부모 ${bone.parent}가 앞에 없습니다`)
    seen.add(bone.id)
    if (!inside(bone.pivot) || (bone.tip && !inside(bone.tip))) problems.push(`${bone.id}: 칸이 캔버스(${doc.width}×${doc.height}) 밖입니다`)
    const word = sideWord(bone.id)
    if (bone.side && bone.side !== 'centre' && bone.side !== word) problems.push(`${bone.id}: 옆이 ${bone.side}이면 이름에 ${bone.side}를 넣습니다`)
    if (word && bone.side === 'centre') problems.push(`${bone.id}: 이름에 ${word}가 있으면 옆은 ${word}입니다`)
  }
  // A bone drawn on one side only has no twin (리뷰 중간 3: a near 더듬이 and a far 집게 are two such bones, not a
  // misnamed pair); only twins are paired, by their names.
  for (const bone of spec.bones) {
    if (bone.tip && spec.bones.some((b) => b.parent === bone.id)) problems.push(`${bone.id}: 자식 뼈가 있는 뼈에는 끝 칸을 주지 않습니다`)
  }
  const roots = spec.bones.filter((b) => b.parent === null)
  if (roots.length !== 1) problems.push(`뿌리 뼈는 하나입니다(지금 ${roots.length}개)`)
  // The 05 check reads a tip only where no child and no IK end says where the bone ends (게: AI gave both).
  const ikLower = new Set(Object.values(spec.ik ?? {}).map((chain) => chain.bones[1]))
  for (const bone of spec.bones) if (bone.tip && ikLower.has(bone.id)) problems.push(`${bone.id}: IK 사슬의 아래 뼈에는 끝 칸을 주지 않습니다(IK 끝 칸이 그 끝입니다)`)
  for (const [name, chain] of Object.entries(spec.ik ?? {})) {
    const [upper, lower] = chain.bones
    if (spec.bones.find((b) => b.id === lower)?.parent !== upper) problems.push(`IK ${name}: ${lower}의 부모가 ${upper}여야 합니다`)
    if (!inside(chain.end)) problems.push(`IK ${name}: 끝 칸이 캔버스 밖입니다`)
  }
  if (problems.length) throw new Error(`뼈 목록을 쓰지 않았습니다: ${problems.join(' / ')}`)
  const radius = Math.max(1, Math.round(old.height * 0.05))
  const bones = spec.bones.map((b) => ({ id: b.id, parent: b.parent, pivot: { ...b.pivot }, radius: b.parent ? radius : radius * 2, partId: b.id, ...(b.side ? { side: b.side } : {}) }))
  const ik = Object.fromEntries(Object.entries(spec.ik ?? {}).map(([name, c]) => [name, { bones: [c.bones[0], c.bones[1]] as [string, string], end: { ...c.end }, bend: c.bend }]))
  const tips = Object.fromEntries(spec.bones.flatMap((b) => (b.tip ? [[b.id, { ...b.tip }]] : [])))
  const depth = (id: string) => (sideWord(id) === 'far' ? 0 : sideWord(id) === 'near' ? 2 : 1)
  const slots = bones.map((b) => ({ id: b.id, bone: b.id, bones: [b.id], shown: true })).sort((a, b) => depth(a.id) - depth(b.id))
  const skeleton = {
    ...old, bones, ik, tips, slots,
    rest: { pivots: Object.fromEntries(bones.map((b) => [b.id, { ...b.pivot }])), ends: Object.fromEntries(Object.entries(ik).map(([name, c]) => [name, { ...c.end }])) }
  }
  return layerChange(doc, index, { ...layer, skeleton })
}

// ── 램프 ─────────────────────────────────────────────────────

/** Repaints every cell of one colour in all shapes of all rig layers; layer replacements by index. */
export async function recolorShapes(doc: PixelDocument, ctx: MethodContext, from: string, to: string): Promise<EditChange[]> {
  const out: EditChange[] = []
  for (const [index, layer] of doc.layers.entries()) {
    if (layer.kind !== 'rig-part') continue
    const shapes: RigShape[] = []
    let changed = false
    for (const shape of layer.shapes) {
      const image = decodePng(await ctx.blobs.get(shape.image))
      let hit = false
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          if (pixelAt(image, x, y) !== from) continue
          setPixel(image, x, y, to)
          hit = true
        }
      }
      if (!hit) {
        shapes.push(shape)
        continue
      }
      changed = true
      shapes.push({ ...shape, image: await ctx.blobs.put(encodePng(image), 'png') })
    }
    if (changed) out.push(...layerChange(doc, index, { ...layer, shapes }))
  }
  return out
}

// ── 다시 짓기 ────────────────────────────────────────────────

export interface BuildOutput {
  parts: PartrigPartsJson
  variants: PartrigVariantJson[]
  motion: PartrigMotionJson
  cutCleanup?: Record<string, RigCutCleanup['cells']>
}

/**
 * Puts a Python `build` result into the rig layer for the given cuts (1-4의 4): a shape of the same part and angle
 * already in the layer is reused (touched shapes are never replaced), only new shapes are added, and only the target
 * cuts get new placements and poses. A reused shape is placed by its own pivot, not the newly turned one's.
 * `motion.frames[].label` is the cut id. Throws when the result names a cut outside `cuts`.
 */
export async function rebuildCuts(
  doc: PixelDocument,
  ctx: MethodContext,
  opts: { layerId: string; cuts: string[]; plan: RigMotionPlan; built: BuildOutput; firstBuild?: boolean }
): Promise<EditChange[]> {
  const { index, layer } = rigLayerAt(doc, opts.layerId)
  const targets = new Set(opts.cuts)
  if (opts.plan.poses.length !== doc.frames.length) throw new Error(`자세 ${opts.plan.poses.length}개와 컷 ${doc.frames.length}개의 수가 다릅니다`)
  for (const cut of targets) {
    if (!doc.frames.some((f) => f.id === cut)) throw new Error(`없는 컷: ${cut}`)
  }
  const outsiders = opts.built.motion.frames.filter((f) => !targets.has(f.label)).map((f) => f.label)
  if (outsiders.length > 0) throw new Error(`다시 짓지 않을 컷의 결과가 들어 있습니다: ${outsiders.join(', ')}`)
  const missing = [...targets].filter((cut) => !opts.built.motion.frames.some((f) => f.label === cut))
  if (missing.length > 0) throw new Error(`다시 지을 컷의 결과가 없습니다: ${cutNumbers(doc, missing)}`)

  const ramps = Object.fromEntries((doc.ramps ?? []).map((r) => [r.name, r.colors]))
  const colors = partrigSymbolColors(opts.built.parts.symbols, ramps, null)
  const childByAttach = attachMap(opts.built.parts)
  const shapes = [...layer.shapes]
  const byVariant = new Map(layer.shapes.map((s) => [`${s.partId}.${variantOf(s)}`, s.id]))
  /** Cells to add to a placement when the reused shape's pivot differs from the built one's ref. */
  const shift = new Map<string, Point>()
  for (const v of resolveCopies(opts.built.variants, opts.built.parts.symbols)) {
    const key = `${v.part}.${v.variant}`
    // A turn of an attached shape (M10e) is its own drawing: it neither takes nor gives the base turn's angle.
    const turned = turnedFrom(v.variant) !== null
    const angle = turned ? null : v.angle ?? angleFromVariant(v.variant)
    const sameAngle = angle === null ? undefined : layer.shapes.find((s) => s.partId === v.part && s.angle === angle)
    const sameName = layer.shapes.find((s) => s.partId === v.part && variantOf(s) === v.variant)
    const reuse = sameName ?? sameAngle
    if (reuse) {
      byVariant.set(key, reuse.id)
      if (opts.firstBuild && sameName) {
        const cleaned = await variantToShape(v, colors, childByAttach, ctx)
        shapes[shapes.indexOf(sameName)] = { ...sameName, image: cleaned.image }
      }
      const ref = v.ref ?? [0, 0]
      if (reuse.pivot) shift.set(key, { x: ref[0] - reuse.pivot.x, y: ref[1] - reuse.pivot.y })
      continue
    }
    const shape = await variantToShape(v, colors, childByAttach, ctx)
    if (turned) shape.angle = null
    shapes.push(shape)
    byVariant.set(key, shape.id)
  }
  const shapeIdOf = (partId: string, variant: string): string => {
    const id = byVariant.get(`${partId}.${variant}`)
    if (!id) throw new Error(`결과가 없는 모양 ${partId}.${variant}를 씁니다`)
    return id
  }
  const frames = { ...layer.frames }
  const poses = { ...layer.poses }
  for (const frame of opts.built.motion.frames) {
    frames[frame.label] = framePlacements(frame, shapeIdOf).map((p, i) => {
      const d = shift.get(`${frame.parts[i].part}.${frame.parts[i].variant}`)
      return d ? { ...p, x: p.x + d.x, y: p.y + d.y } : p
    })
    poses[frame.label] = opts.plan.poses[doc.frames.findIndex((f) => f.id === frame.label)]
  }
  const next: RigPartLayer = { ...layer, shapes, frames, poses }
  if (layer.cutCleanup || opts.built.cutCleanup) {
    const patches = { ...layer.cutCleanup }
    for (const id of targets) {
      const cells = opts.built.cutCleanup?.[id]
      if (cells) patches[id] = { source: cutCleanupSource(next, id), cells }
      else delete patches[id]
    }
    if (Object.keys(patches).length) next.cutCleanup = patches
    else delete next.cutCleanup
  }
  const left = (layer.needsRebuild ?? []).filter((cut) => !targets.has(cut))
  if (layer.needsRebuild) next.needsRebuild = left
  return layerChange(doc, index, next)
}

/** Clip just the selected setup image. Never reassign a neighbour or expose a hole. */
export async function recutPartFence(doc: PixelDocument, ctx: MethodContext, layerId: string, partId: string,
  shapes: GuideShape[], includeHidden: boolean, hiddenPartIds?: string[]): Promise<EditChange[]> {
  const { index, layer } = rigLayerAt(doc, layerId)
  const frame = doc.frames[0].id
  const order = rigDrawOrder(layer.parts.map(p => p.id), layer.frames[frame] ?? [])
  const at = order.findIndex(p => p.partId === partId)
  if (at < 0 || !shapes.length) throw new Error('다시 자를 부위와 울타리를 골라 주세요.')
  const placement = order[at]
  const shape = shapeOf(layer, placement.shapeId)
  const image = decodePng(await ctx.blobs.get(shape.image))
  const hidden = await hiddenCells(doc, ctx, layer, frame, shape.id, false)
  // Screen visibility decides which pixels to cut. Protect hand edits and the composite with the full order.
  const screenHidden = hiddenPartIds?.length && !includeHidden
    ? await hiddenCells(doc, ctx, { ...layer, frames: { [frame]: order.filter(p => !hiddenPartIds.includes(p.partId)) } }, frame, shape.id, false)
    : hidden
  const below = blankImage(doc.width, doc.height)
  for (const p of order.slice(0, at)) paste(below, decodePng(await ctx.blobs.get(shapeOf(layer, p.shapeId).image)), p.x, p.y, p.swap)
  const inside = new Set<number>()
  for (const [y, a, b] of guideSpans(shapes, doc.width, doc.height)) for (let x = a; x <= b; x++) inside.add(y * doc.width + x)
  let kept = 0, removed = 0, removedHidden = 0
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const color = pixelAt(image, x, y)
    if (!color) continue
    const cx = x + placement.x, cy = y + placement.y
    const covered = hidden.has(x + ',' + y)
    if ((!includeHidden && screenHidden.has(x + ',' + y)) || inside.has(cy * doc.width + cx)) {
      kept++
      continue
    }
    if (shape.touched || (covered && ['hand','drawn'].includes(shape.hidden?.state ?? '')) ||
      layer.moves?.some(m => m.part === partId && ('cells' in m ? m.cells.some(([a,b]) => a === cx && b === cy)
        : cx >= m.box[0] && cx <= m.box[2] && cy >= m.box[1] && cy <= m.box[3]))) throw new Error('손으로 고친 픽셀이 잘립니다. 울타리를 넓혀 주세요.')
    if (!covered && pixelAt(below, cx, cy) !== (placement.swap[color] ?? color)) throw new Error('다른 부위와 경계가 맞지 않습니다. 울타리를 넓히거나 칸을 먼저 옮겨 주세요.')
    setPixel(image, x, y, null)
    removed++
    if (covered) removedHidden++
  }
  if (!kept) throw new Error('울타리 안에 남을 부위가 없습니다.')
  if (!removed) return []
  const next = { ...shape, image: await ctx.blobs.put(encodePng(image), 'png'),
    ...(shape.hidden && { hidden: { ...shape.hidden, emptyCells: shape.hidden.emptyCells + removedHidden } }),
    ...(shape.dither && { dither: shape.dither.filter(({x,y}) => pixelAt(image,x,y)) }) }
  return layerChange(doc, index, { ...layer, shapes: layer.shapes.map(s => s === shape ? next : s) })
}
