import { randomUUID } from 'node:crypto'
import type { BlobRef } from '../../blobs'
import type { EditChange, ValueChange } from '../../edits'
import type { JsonValue } from '../../json'
import type { MethodContext } from '../../method'
import type { CellsChange } from './cells'
import type { Layer, PixelDocument } from './document'
import { layerGrid } from './grid'
import { replaceColor } from './tools/fill'
import { isPaletteHex } from './tools/color'

/**
 * Builders for document changes that are not single cells: palette colours and the layer list. Each returns the
 * changes of one edit bundle, so the editor and the AI tools record them the same way.
 */

const json = (value: unknown): JsonValue => structuredClone(value) as JsonValue

function layerIndex(doc: PixelDocument, layerId: string): number {
  const i = doc.layers.findIndex((l) => l.id === layerId)
  if (i < 0) throw new Error(`없는 레이어: ${layerId}`)
  return i
}

function layersChange(doc: PixelDocument, after: Layer[]): ValueChange {
  return { type: 'value', path: ['layers'], before: json(doc.layers), after: json(after) }
}

export function addPaletteColor(doc: PixelDocument, color: string): EditChange[] {
  if (!isPaletteHex(color)) throw new Error(`색이 #rrggbb 꼴이 아닙니다: ${color}`)
  if (doc.palette.includes(color)) throw new Error(`${color}는 이미 팔레트에 있습니다`)
  if (doc.palette.length >= 256) throw new Error('팔레트는 256색까지입니다')
  // The whole list, so undo takes the colour away again instead of leaving a null at its place.
  return [{ type: 'value', path: ['palette'], before: json(doc.palette), after: json([...doc.palette, color]) }]
}

/**
 * Changes one palette colour and repaints every cell of the old colour in all drawn layers and frames, so the
 * picture keeps using only palette colours.
 */
export async function editPaletteColor(doc: PixelDocument, ctx: MethodContext, from: string, to: string): Promise<EditChange[]> {
  const index = doc.palette.indexOf(from)
  if (index < 0) throw new Error(`${from}는 팔레트에 없습니다`)
  if (!isPaletteHex(to)) throw new Error(`색이 #rrggbb 꼴이 아닙니다: ${to}`)
  if (from === to) return []
  if (doc.palette.includes(to)) throw new Error(`${to}는 이미 팔레트에 있습니다`)
  const changes: EditChange[] = [{ type: 'value', path: ['palette', index], before: from, after: to }]
  for (const layer of doc.layers) {
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') continue
    for (const frameId of Object.keys(layer.cels)) {
      const cells = replaceColor(await layerGrid(doc, ctx, layer, frameId), from, to)
      if (cells.length === 0) continue
      const change: CellsChange = { type: 'cells', layerId: layer.id, frameId, cells }
      changes.push(change)
    }
  }
  return changes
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
  const j = i + delta
  if (j < 0 || j >= doc.layers.length) return []
  const after = [...doc.layers]
  ;[after[i], after[j]] = [after[j], after[i]]
  return [layersChange(doc, after)]
}

/** A new empty drawn layer on top. An effect layer's name gets the `fx.` prefix if it lacks one. */
export function addLayer(doc: PixelDocument, kind: 'pixel' | 'fx', name: string): { changes: EditChange[]; layerId: string } {
  const trimmed = name.trim() || (kind === 'fx' ? '이펙트' : '새 레이어')
  const layerName = kind === 'fx' && !trimmed.startsWith('fx.') ? `fx.${trimmed}` : trimmed
  const layerId = randomUUID()
  const layer: Layer = { id: layerId, name: layerName, visible: true, kind, cels: {} }
  return { changes: [layersChange(doc, [...doc.layers, layer])], layerId }
}

/** A reference picture laid at the very bottom. It is drawn under everything and never edited. */
export function addReferenceLayer(doc: PixelDocument, image: BlobRef, name: string): { changes: EditChange[]; layerId: string } {
  const layerId = randomUUID()
  const layer: Layer = { id: layerId, name: name.trim() || '밑그림', visible: true, kind: 'reference', image, x: 0, y: 0 }
  return { changes: [layersChange(doc, [layer, ...doc.layers])], layerId }
}
