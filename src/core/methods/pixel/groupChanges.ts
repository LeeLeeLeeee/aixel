import { randomUUID } from 'node:crypto'
import { EditRefusedError } from '../../draftErrors'
import type { EditChange } from '../../edits'
import type { JsonValue } from '../../../shared/json'
import { isUserReference, isLegacyGroundShadow, type Layer, type LayerGroup, type PixelDocument } from './document'
import { keepDrawSlots, layerIndex, layersChange, withOrderOffset } from './docChanges'
import { drawOrder } from './grid'

/** Builders for groups of drawn layers. A group only marks its layers, so making or taking one apart changes no picture. */

const isDrawn = (layer: Layer | undefined): layer is Layer => !!layer && (layer.kind === 'pixel' || layer.kind === 'fx') && !isLegacyGroundShadow(layer)
const members = (doc: PixelDocument, groupId: string): Layer[] => doc.layers.filter((layer) => layer.groupId === groupId)

function withGroup(layer: Layer, groupId: string | null): Layer {
  const { groupId: _group, ...rest } = layer
  return (groupId === null ? rest : { ...rest, groupId }) as Layer
}

/** The new layer list, with the groups it leaves empty taken off. */
export function layerListChanges(doc: PixelDocument, after: Layer[], groups: LayerGroup[] = doc.groups ?? []): EditChange[] {
  const used = new Set(after.map(({ groupId }) => groupId))
  const kept = groups.filter(({ id }) => used.has(id))
  const before = doc.groups ?? null
  const next = kept.length ? kept : null
  const changes: EditChange[] = [layersChange(doc, after)]
  if (JSON.stringify(before) !== JSON.stringify(next)) {
    changes.push({ type: 'value', path: ['groups'], before: before as unknown as JsonValue, after: next as unknown as JsonValue })
  }
  return changes
}

function groupOf(doc: PixelDocument, groupId: string): LayerGroup {
  const group = doc.groups?.find(({ id }) => id === groupId)
  if (!group || members(doc, groupId).length === 0) throw new Error('없는 묶음입니다')
  return group
}

/** The layer under this one's group, or under the layer itself. */
function under(doc: PixelDocument, layerId: string): Layer | undefined {
  const at = layerIndex(doc, layerId)
  const { groupId } = doc.layers[at]
  return doc.layers[(groupId === undefined ? at : doc.layers.findIndex((layer) => layer.groupId === groupId)) - 1]
}

export function groupDownWhy(doc: PixelDocument, layerId: string): string | null {
  const layer = doc.layers.find(({ id }) => id === layerId)
  if (!isDrawn(layer)) return '그림이나 이펙트 레이어만 묶음'
  const below = under(doc, layerId)
  if (!isDrawn(below)) return '아래에 묶을 레이어 없음'
  return layer.groupId !== undefined && below.groupId !== undefined ? '아래 레이어가 다른 묶음에 있음' : null
}

/** Puts the layer and the one under it in one group, or the one outside into the other's group. */
export function groupDown(doc: PixelDocument, layerId: string): { changes: EditChange[]; groupId: string } {
  const why = groupDownWhy(doc, layerId)
  if (why) throw new EditRefusedError(why)
  const layer = doc.layers[layerIndex(doc, layerId)]
  const below = under(doc, layerId)!
  const known = layer.groupId ?? below.groupId
  const groupId = known ?? randomUUID()
  const names = new Set(doc.groups?.map(({ name }) => name))
  const count = Array.from({ length: names.size + 1 }, (_, i) => i ? `묶음 ${i + 1}` : '묶음').find((name) => !names.has(name))!
  const groups = known ? doc.groups : [...doc.groups ?? [], { id: groupId, name: count }]
  return { groupId, changes: layerListChanges(doc, doc.layers.map((item) => item === layer || item === below ? withGroup(item, groupId) : item), groups) }
}

export function ungroup(doc: PixelDocument, groupId: string): EditChange[] {
  groupOf(doc, groupId)
  return layerListChanges(doc, doc.layers.map((layer) => layer.groupId === groupId ? withGroup(layer, null) : layer))
}

/** A layer between others of its group cannot leave without changing its place. */
export function leaveGroupWhy(doc: PixelDocument, layerId: string): string | null {
  const layer = doc.layers.find(({ id }) => id === layerId)
  if (!layer?.groupId) return '묶음에 든 레이어 아님'
  const group = members(doc, layer.groupId)
  return layer === group[0] || layer === group.at(-1) ? null : '묶음 맨 앞이나 맨 뒤로 옮긴 뒤 뺌'
}

export function leaveGroup(doc: PixelDocument, layerId: string): EditChange[] {
  const why = leaveGroupWhy(doc, layerId)
  if (why) throw new EditRefusedError(why)
  return layerListChanges(doc, doc.layers.map((layer) => layer.id === layerId ? withGroup(layer, null) : layer))
}

export function renameGroup(doc: PixelDocument, groupId: string, name: string): EditChange[] {
  const group = groupOf(doc, groupId)
  const next = name.trim()
  if (!next) throw new EditRefusedError('묶음 이름이 비어 있습니다')
  if (next === group.name) return []
  return [{ type: 'value', path: ['groups', doc.groups!.indexOf(group), 'name'], before: group.name, after: next }]
}

/** Shows or hides, locks or unlocks every layer of the group. */
export function setGroup(doc: PixelDocument, groupId: string, set: { visible: boolean } | { locked: boolean }): EditChange[] {
  groupOf(doc, groupId)
  const after = doc.layers.map((layer): Layer => {
    if (layer.groupId !== groupId) return layer
    if ('visible' in set) return { ...layer, visible: set.visible }
    const { locked: _locked, ...open } = layer
    return (set.locked ? { ...open, locked: true } : open) as Layer
  })
  return JSON.stringify(after) === JSON.stringify(doc.layers) ? [] : [layersChange(doc, after)]
}

// ---------- order ----------

type Span = [from: number, to: number]

function spanOf(doc: PixelDocument, at: number): Span {
  const { groupId } = doc.layers[at]
  if (groupId === undefined) return [at, at]
  const inside = doc.layers.flatMap((layer, i) => layer.groupId === groupId ? [i] : [])
  return [inside[0], inside.at(-1)!]
}

/** The first cut where another layer is drawn between the group's, by the order its cels have there. */
function mixedWhy(doc: PixelDocument, groupId: string): string | null {
  for (const [at, { id: frameId }] of doc.frames.entries()) {
    const drawn = drawOrder(doc, frameId).map((id) => doc.layers.find((layer) => layer.id === id)!)
      .filter((layer) => layer.kind !== 'reference' && (layer.kind === 'rig-part' ? layer.visible && layer.frames[frameId]?.length : layer.cels[frameId]))
    const inside = drawn.flatMap((layer, i) => layer.groupId === groupId ? [i] : [])
    const between = drawn.slice(inside[0], (inside.at(-1) ?? -1) + 1).filter((layer) => layer.groupId !== groupId)
    if (between.length) return `${at + 1}번 컷에서 ${between.map(({ name }) => `「${name}」`).join(', ')} 레이어가 묶음 사이에 끼어 있어 못 옮김`
  }
  return null
}

function moveSpan(doc: PixelDocument, [from, to]: Span, delta: 1 | -1): EditChange[] {
  const next = delta > 0 ? to + 1 : from - 1
  // The old shadow layer is skipped with the layer past it, as one layer moving is.
  const past = doc.layers[next] && isLegacyGroundShadow(doc.layers[next]) ? next + delta : next
  if (!doc.layers[past]) return []
  const [other, end] = spanOf(doc, past)
  const low: Span = delta > 0 ? [from, to] : [Math.min(other, next), Math.max(end, next)]
  const high: Span = delta > 0 ? [Math.min(other, next), Math.max(end, next)] : [from, to]
  const part = ([a, b]: Span): Layer[] => doc.layers.slice(a, b + 1)
  const place = (layers: Layer[]): Layer[] => [...doc.layers.slice(0, low[0]), ...layers, ...doc.layers.slice(high[1] + 1)]
  const swapped = [...part(high), ...part(low)]
  if (swapped.some(isUserReference)) return [layersChange(doc, keepDrawSlots(doc.layers, place(swapped)))]
  // Each side keeps the steps between its own layers' slots, so the order inside it stays.
  const slots = ([a, b]: Span): number[] => part([a, b]).map((layer, i) => a + i + (layer.orderOffset ?? 0))
  const down = Math.min(...slots(low)) - Math.min(...slots(high))
  const up = Math.max(...slots(high)) - Math.max(...slots(low))
  const moved = [...slots(high).map((slot) => slot + down), ...slots(low).map((slot) => slot + up)]
  return [layersChange(doc, place(swapped.map((layer, i) => withOrderOffset(layer, moved[i] - low[0] - i))))]
}

function moved(doc: PixelDocument, changes: EditChange[]): PixelDocument {
  const change = changes[0]
  return change && 'after' in change ? { ...doc, layers: change.after as unknown as Layer[] } : doc
}

/** `delta` +1 moves the whole group one step to the front. The order inside it stays in every cut. */
export function moveGroup(doc: PixelDocument, groupId: string, delta: 1 | -1): EditChange[] {
  groupOf(doc, groupId)
  const changes = moveSpan(doc, spanOf(doc, doc.layers.findIndex((layer) => layer.groupId === groupId)), delta)
  const why = mixedWhy(doc, groupId) ?? mixedWhy(moved(doc, changes), groupId)
  if (why) throw new EditRefusedError(why)
  return changes
}

/** A layer beside a group goes past all of it. Null: no group is met, and the layer moves as it always did. */
export function moveLayerPastGroup(doc: PixelDocument, layerId: string, delta: 1 | -1): EditChange[] | null {
  const at = layerIndex(doc, layerId)
  const next = doc.layers[at + delta]
  const past = next && isLegacyGroundShadow(next) ? doc.layers[at + 2 * delta] : next
  const { groupId } = doc.layers[at]
  if (groupId !== undefined) {
    if (past?.groupId !== groupId) throw new EditRefusedError(delta > 0 ? '묶음 안에서 맨 앞' : '묶음 안에서 맨 뒤')
    return null
  }
  return past?.groupId === undefined ? null : moveSpan(doc, [at, at], delta)
}
