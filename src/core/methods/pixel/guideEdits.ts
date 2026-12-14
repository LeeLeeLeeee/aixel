import type { ValueChange } from '../../edits'
import { canonicalJson, hashJson } from '../../hash'
import type { JsonValue } from '../../json'
import { guidePartIds, parsePartGuides, type GuideGroup, type GuideShape, type PartGuideEdit, type PartGuides } from '../../../shared/partGuides'
import type { PixelDocument, Point } from './document'
import { rigLayerAt } from './rigChanges'

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

function shapeKey(shape: GuideShape): string {
  if (shape.kind !== 'capsule' || shape.from.x < shape.to.x || (shape.from.x === shape.to.x && shape.from.y <= shape.to.y)) {
    return canonicalJson(shape)
  }
  return canonicalJson({ ...shape, from: shape.to, to: shape.from })
}

/** Same context and geometry, regardless of guide list or shape list order. Slot order follows the rig. */
export function partGuideHash(guides: PartGuides | undefined, slots: readonly string[]): string | null {
  const parsed = parsePartGuides(guides, slots)
  if (!parsed) return null
  const groups = parsed.groups
    .map(({ id, parts, shapes }) => ({ id, parts: [...parts].sort(), shapes: shapes.map(shapeKey).sort() }))
    .sort((a, b) => compare(a.id, b.id))
  return hashJson({ ...parsed, slots, groups })
}

function translatedShape(shape: GuideShape, delta: Point): GuideShape {
  const move = ({ x, y }: Point) => ({ x: x + delta.x, y: y + delta.y })
  return shape.kind === 'capsule'
    ? { ...shape, from: move(shape.from), to: move(shape.to) }
    : { ...shape, center: move(shape.center) }
}

function applyGuideEdit(guides: PartGuides, edit: PartGuideEdit): GuideGroup[] {
  const groups = [...guides.groups]
  if (edit.kind === 'addGroup') return [...groups, { id: edit.id, parts: edit.parts, shapes: [] }]
  const i = groups.findIndex(({ id }) => id === edit.id)
  if (i < 0) throw new Error('고른 울타리가 없습니다')
  const group = groups[i]
  const shapes = [...group.shapes]
  switch (edit.kind) {
    case 'deleteGroup':
      groups.splice(i, 1)
      break
    case 'setParts':
      groups[i] = { ...group, parts: edit.parts }
      break
    case 'splitGroup':
      if (edit.parts.some((id) => !group.parts.includes(id))) throw new Error('나눌 울타리에서 부위를 골라 주세요')
      groups[i] = { ...group, parts: group.parts.filter((id) => !edit.parts.includes(id)) }
      groups.splice(i + 1, 0, { id: edit.newId, parts: edit.parts, shapes })
      break
    case 'addShape':
      groups[i] = { ...group, shapes: [...shapes, edit.shape] }
      break
    case 'deleteShape':
    case 'moveShape':
    case 'resizeShape': {
      const shape = shapes[edit.index]
      if (!shape) throw new Error('고른 울타리 도형이 없습니다')
      if (edit.kind === 'deleteShape') shapes.splice(edit.index, 1)
      if (edit.kind === 'moveShape') shapes[edit.index] = translatedShape(shape, edit.delta)
      if (edit.kind === 'resizeShape' && shape.kind !== edit.shape.kind) throw new Error('크기를 바꿀 울타리 도형이 다릅니다')
      if (edit.kind === 'resizeShape') shapes[edit.index] = edit.shape
      groups[i] = { ...group, shapes }
      break
    }
  }
  return groups
}

export function guideChanges(doc: PixelDocument, layerId: string, edit: PartGuideEdit): ValueChange[] {
  const { index, layer } = rigLayerAt(doc, layerId)
  const before = layer.guides
  const initial = before ?? (edit.kind === 'addGroup' && edit.context
    ? { ...edit.context, v: 1 as const, groups: [] }
    : undefined)
  if (!initial) throw new Error('울타리를 그릴 손질 판을 확인해 주세요')
  if (initial.width !== doc.width || initial.height !== doc.height) throw new Error('울타리와 그림의 크기가 다릅니다')
  const after = parsePartGuides({ ...initial, groups: applyGuideEdit(initial, edit) }, guidePartIds(layer))
  if (canonicalJson(before) === canonicalJson(after)) return []
  // StageStore reparses after applying an edit. Missing guides therefore save without the key.
  return [{
    type: 'value', path: ['layers', index, 'guides'],
    before: structuredClone(before ?? null) as unknown as JsonValue,
    after: (after ?? null) as unknown as JsonValue
  }]
}
