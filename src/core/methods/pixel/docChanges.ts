import { randomUUID } from 'node:crypto'
import type { BlobRef } from '../../blobs'
import type { EditChange, ValueChange } from '../../edits'
import type { JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import type { CellsChange } from './cells'
import { isLegacyGroundShadow, isUserReference, type Layer, type PixelDocument } from './document'
import { layerGrid } from './grid'
import { replaceColor } from './tools/fill'
import { isPaletteHex } from './tools/color'
import { recolorShapes } from './rigChanges'

/**
 * Builders for document changes that are not single cells: palette colours and the layer list. Each returns the
 * changes of one edit bundle, so the editor and the AI tools record them the same way.
 */

const json = (value: unknown): JsonValue => structuredClone(value) as JsonValue

export function layerIndex(doc: PixelDocument, layerId: string): number {
  const i = doc.layers.findIndex((l) => l.id === layerId)
  if (i < 0) throw new Error(`없는 레이어: ${layerId}`)
  return i
}

export function layersChange(doc: PixelDocument, after: Layer[]): ValueChange {
  return { type: 'value', path: ['layers'], before: json(doc.layers), after: json(after) }
}

export function withOrderOffset(layer: Layer, offset: number): Layer {
  if (offset === (layer.orderOffset ?? 0)) return layer
  if (offset !== 0) return { ...layer, orderOffset: offset }
  const { orderOffset: _offset, ...rest } = layer
  return rest as Layer
}

/** Keep every other layer in the same relative compositing slot when user references move. */
export function keepDrawSlots(before: Layer[], after: Layer[]): Layer[] {
  const oldIndexes = new Map(before.map((layer, index) => [layer.id, index]))
  const anchor = after.findIndex((layer) => !isUserReference(layer) && oldIndexes.has(layer.id))
  const shift = anchor < 0 ? 0 : anchor - oldIndexes.get(after[anchor].id)!
  return after.map((layer, index) => {
    const oldIndex = oldIndexes.get(layer.id)
    if (oldIndex === undefined || isUserReference(layer)) return layer
    return withOrderOffset(layer, oldIndex + (layer.orderOffset ?? 0) + shift - index)
  })
}

export function addPaletteColor(doc: PixelDocument, color: string): EditChange[] {
  if (!isPaletteHex(color)) throw new Error(`색이 #rrggbb 꼴이 아닙니다: ${color}`)
  if (doc.palette.includes(color)) throw new Error(`${color}는 이미 팔레트에 있습니다`)
  if (doc.palette.length >= 256) throw new Error('팔레트는 256색까지입니다')
  // The whole list, so undo takes the colour away again instead of leaving a null at its place.
  return [{ type: 'value', path: ['palette'], before: json(doc.palette), after: json([...doc.palette, color]) }]
}

/**
 * Changes one palette colour and repaints every cell of the old colour in all drawn layers and frames and in every
 * rig shape, so the picture keeps using only palette colours. Ramps that hold the colour follow.
 */
export async function editPaletteColor(doc: PixelDocument, ctx: MethodContext, from: string, to: string): Promise<EditChange[]> {
  const index = doc.palette.indexOf(from)
  if (index < 0) throw new Error(`${from}는 팔레트에 없습니다`)
  if (!isPaletteHex(to)) throw new Error(`색이 #rrggbb 꼴이 아닙니다: ${to}`)
  if (from === to) return []
  if (doc.palette.includes(to)) throw new Error(`${to}는 이미 팔레트에 있습니다`)
  const changes: EditChange[] = [{ type: 'value', path: ['palette', index], before: from, after: to }]
  for (const layer of doc.layers) {
    if (isLegacyGroundShadow(layer) || (layer.kind !== 'pixel' && layer.kind !== 'fx')) continue
    for (const frameId of Object.keys(layer.cels)) {
      const cells = replaceColor(await layerGrid(doc, ctx, layer, frameId), from, to)
      if (cells.length === 0) continue
      const change: CellsChange = { type: 'cells', layerId: layer.id, frameId, cells }
      changes.push(change)
    }
  }
  changes.push(...(await recolorShapes(doc, ctx, from, to)))
  if (doc.ramps?.some((r) => r.colors.includes(from))) {
    const ramps = doc.ramps.map((r) => ({ ...r, colors: r.colors.map((c) => (c === from ? to : c)) }))
    changes.push({ type: 'value', path: ['ramps'], before: json(doc.ramps), after: json(ramps) })
  }
  return changes
}

/**
 * A ramp's steps, dark to light (1-3). `before` null adds it, `after` null removes it. Changing one step's colour
 * to a colour not in the palette recolours the document like a palette edit; other changes need every colour in
 * the palette already. Removed colours stay in the palette.
 */
export async function setRamp(doc: PixelDocument, ctx: MethodContext, name: string, before: string[] | null, after: string[] | null): Promise<EditChange[]> {
  const ramps = doc.ramps ?? []
  const current = ramps.find((r) => r.name === name)?.colors ?? null
  if (JSON.stringify(current) !== JSON.stringify(before)) throw new Error(`램프 ${name}의 지금 단계가 before와 다릅니다`)
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (before && after && before.length === after.length) {
    const changed = before.map((c, i) => [c, after[i]] as const).filter(([a, b]) => a !== b)
    if (changed.length === 1 && !doc.palette.includes(changed[0][1])) return editPaletteColor(doc, ctx, changed[0][0], changed[0][1])
  }
  if (after) {
    if (!name.trim()) throw new Error('램프 이름이 비어 있습니다')
    const outside = after.filter((c) => !doc.palette.includes(c))
    if (outside.length > 0) throw new Error(`팔레트에 없는 색입니다: ${outside.join(', ')}. 단계 색 하나를 바꾸면 문서 전체가 새 색으로 바뀌고, 단계를 더하려면 팔레트에 먼저 넣어 주세요`)
  }
  const next = after === null ? ramps.filter((r) => r.name !== name) : current === null ? [...ramps, { name, colors: after }] : ramps.map((r) => (r.name === name ? { name, colors: after } : r))
  return [{ type: 'value', path: ['ramps'], before: json(doc.ramps ?? null), after: json(next) }]
}

export function renameLayer(doc: PixelDocument, layerId: string, name: string): EditChange[] {
  const i = layerIndex(doc, layerId)
  const next = name.trim()
  if (!next) throw new Error('레이어 이름이 비어 있습니다')
  if (doc.layers[i].kind === 'fx' && !next.startsWith('fx.')) throw new Error('이펙트 레이어 이름은 fx.로 시작합니다')
  if (next === doc.layers[i].name) return []
  return [{ type: 'value', path: ['layers', i, 'name'], before: doc.layers[i].name, after: next }]
}

export function setLayerVisible(doc: PixelDocument, layerId: string, visible: boolean): EditChange[] {
  const i = layerIndex(doc, layerId)
  if (doc.layers[i].visible === visible) return []
  return [{ type: 'value', path: ['layers', i, 'visible'], before: !visible, after: visible }]
}

/** `delta` +1 moves the layer one step to the front (up the list), −1 one step back. */
export function moveLayer(doc: PixelDocument, layerId: string, delta: 1 | -1): EditChange[] {
  const i = layerIndex(doc, layerId)
  const next = doc.layers[i + delta]
  const j = i + (next && isLegacyGroundShadow(next) ? 2 : 1) * delta
  if (j < 0 || j >= doc.layers.length) return []
  const after = [...doc.layers]
  ;[after[i], after[j]] = [after[j], after[i]]
  if (isUserReference(after[i]) || isUserReference(after[j])) return [layersChange(doc, keepDrawSlots(doc.layers, after))]
  after[i] = withOrderOffset(after[i], doc.layers[i].orderOffset ?? 0)
  after[j] = withOrderOffset(after[j], doc.layers[j].orderOffset ?? 0)
  return [layersChange(doc, after)]
}

/** A new empty drawn layer on top. An effect layer's name gets the `fx.` prefix if it lacks one. */
export function addLayer(doc: PixelDocument, kind: 'pixel' | 'fx', name: string): { changes: EditChange[]; layerId: string } {
  const trimmed = name.trim() || (kind === 'fx' ? '이펙트' : '새 레이어')
  const layerName = kind === 'fx' && !trimmed.startsWith('fx.') ? `fx.${trimmed}` : trimmed
  const layerId = randomUUID()
  const topSlot = Math.max(-1, ...doc.layers.map((layer, index) => index + (layer.orderOffset ?? 0)))
  const offset = Math.max(0, topSlot + 1 - doc.layers.length)
  const layer: Layer = { id: layerId, name: layerName, visible: true, kind, cels: {}, ...(offset ? { orderOffset: offset } : {}) }
  return { changes: [layersChange(doc, [...doc.layers, layer])], layerId }
}

/** A user reference above older user references and below drawn artwork. */
export function addReferenceLayer(doc: PixelDocument, image: BlobRef, name: string, frameId?: string): { changes: EditChange[]; layerId: string } {
  const layerId = randomUUID()
  const layer: Layer = { id: layerId, name: name.trim() || '밑바탕', visible: true, kind: 'reference', source: 'user', image, x: 0, y: 0, ...(frameId === undefined ? {} : { frameId }) }
  const underlays = doc.layers.filter(isUserReference)
  const after = doc.layers.filter((existing) => !isUserReference(existing))
  const firstDrawing = after.findIndex((l) => l.kind !== 'reference')
  after.splice(firstDrawing === -1 ? after.length : firstDrawing, 0, ...underlays, layer)
  return { changes: [layersChange(doc, keepDrawSlots(doc.layers, after))], layerId }
}

/** A user reference keeps its slot, visibility and offset; only its picture and name change. */
export function replaceReferenceImage(doc: PixelDocument, layerId: string, image: BlobRef, name: string): EditChange[] {
  const index = layerIndex(doc, layerId)
  const why = referenceDeleteWhy(doc.layers[index])
  if (why) throw new Error(why)
  return [layersChange(doc, doc.layers.map((layer, i) => i === index ? { ...layer, image, name } as Layer : layer))]
}

export function referenceDeleteWhy(layer: Layer): string | null {
  if (layer.kind !== 'reference') return '밑바탕만 지울 수 있습니다'
  if (!isUserReference(layer)) return '단계에서 쓰는 밑바탕은 지울 수 없습니다'
  return null
}

export function deleteReferenceLayer(doc: PixelDocument, layerId: string): EditChange[] {
  const index = layerIndex(doc, layerId)
  const why = referenceDeleteWhy(doc.layers[index])
  if (why) throw new Error(why)
  return [layersChange(doc, keepDrawSlots(doc.layers, doc.layers.filter((layer) => layer.id !== layerId)))]
}
