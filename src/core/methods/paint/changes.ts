import type { PaintChange, PaintDocument, PaintLayer, PaintLayerSettings, PaintPngRef, PaintTile } from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import { canonicalJson } from '../../hash'
import { asArray, asInt, asRecord, asString } from '../../../shared/json'
import {
  layeredVersion, PAINT_MAX_LAYERS, parsePaintDocument, parseLayer, parseLayerSettings, parsePaintLayout, parseRect, parseRedrawMask, parseTiles, pngRef, tileKey, tileRows
} from './document'
import { validatePaintTiles } from './tiles'

type Direction = 'forward' | 'backward'
type Applied = { doc: PaintDocument; recorded: PaintChange | PaintChange[] }

function requireCurrent(current: unknown, expected: unknown): void {
  if (canonicalJson(current) !== canonicalJson(expected)) throw new Error('지금 2D 그림이 편집에 담긴 시작 값과 다릅니다.')
}

function parseLayerOrder(raw: unknown, { layers, canvas }: PaintDocument): PaintLayerSettings[] {
  const settings = asArray(raw, '레이어 설정').map(value => parseLayerSettings(value, canvas.height))
  const allIds = new Set(settings.map(({ id }) => id))
  if (settings.length !== layers.length || allIds.size !== layers.length || layers.some(({ id }) => !allIds.has(id))) {
    throw new Error('레이어 설정은 지금 있는 레이어를 각각 한 번씩 넣어 주세요.')
  }
  return settings
}

export async function applyPaintChange(doc: PaintDocument, value: unknown, blobs: BlobStore, direction: Direction): Promise<Applied> {
  const raw = asRecord(value, '2D 편집')
  const forward = direction === 'forward'
  const from = <T>(change: { before: T; after: T }): T => forward ? change.before : change.after
  const to = <T>(change: { before: T; after: T }): T => forward ? change.after : change.before
  const { canvas } = doc

  switch (raw.type) {
    case 'paint-background': {
      const recorded = { type: raw.type, before: parsePaintDocument(raw.before), after: parsePaintDocument(raw.after) } as const
      requireCurrent(doc, from(recorded))
      const next = to(recorded)
      for (const layer of next.layers) await validatePaintTiles(blobs, next.canvas, layer.tiles)
      for (const tiles of Object.values(next.exposed ?? {})) await validatePaintTiles(blobs, next.canvas, tiles)
      return { doc: next, recorded }
    }
    case 'paint-tiles': {
      const layerId = asString(raw.layerId, '레이어 ID')
      const layer = doc.layers.find(({ id }) => id === layerId)
      if (!layer) throw new Error('고칠 레이어가 없습니다.')
      const ref = (value: unknown): PaintPngRef | null => value === null ? null : pngRef(value)
      const tiles = tileRows(raw.tiles, canvas, ({ before, after }) => ({ before: ref(before), after: ref(after) }))
      const base = { type: raw.type, layerId, tiles } as const
      const operation = raw.operation
      let recorded: PaintChange
      if (operation === 'transform') {
        const source = parseRect(raw.source, '옮기기 전 영역')
        const destination = parseRect(raw.destination, '옮긴 뒤 영역')
        if ([source, destination].some(({ x, y, width, height }) => x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height)) {
          throw new Error('변형으로 그림이 캔버스 밖에서 잘립니다.')
        }
        recorded = { ...base, operation, source, destination }
      } else if (operation === 'brush' || operation === 'eraser' || operation === 'masked-redraw') {
        recorded = { ...base, operation }
      } else {
        throw new Error('2D 타일을 고친 도구를 확인해 주세요.')
      }
      const current = new Map(layer.tiles.map((tile) => [tileKey(tile), tile]))
      const added: PaintTile[] = []
      for (const tile of tiles) {
        const key = tileKey(tile)
        requireCurrent(current.get(key)?.png ?? null, from(tile))
        const png = to(tile)
        if (png) {
          const next = { x: tile.x, y: tile.y, png }
          current.set(key, next)
          added.push(next)
        } else {
          current.delete(key)
        }
      }
      await validatePaintTiles(blobs, canvas, added)
      const sorted = [...current.values()].sort((a, b) => tileKey(a) - tileKey(b))
      return { doc: { ...doc, layers: doc.layers.map((row) => row.id === layerId ? { ...row, tiles: sorted } : row) }, recorded }
    }
    case 'paint-selection': {
      const selection = (value: unknown) => value === null ? null : parseTiles(value, canvas)
      const recorded = { type: raw.type, before: selection(raw.before), after: selection(raw.after) } as const
      requireCurrent(doc.selection, from(recorded))
      const next = to(recorded)
      await validatePaintTiles(blobs, canvas, next ?? [], true)
      return { doc: { ...doc, selection: next }, recorded }
    }
    case 'paint-redraw-mask': {
      const recorded = { type: raw.type, before: parseRedrawMask(raw.before, doc), after: parseRedrawMask(raw.after, doc) } as const
      requireCurrent(doc.redrawMask, from(recorded))
      const next = to(recorded)
      await validatePaintTiles(blobs, canvas, next?.tiles ?? [], true)
      return { doc: { ...doc, redrawMask: next }, recorded }
    }
    case 'paint-layers': {
      const recorded = { type: raw.type, before: parseLayerOrder(raw.before, doc), after: parseLayerOrder(raw.after, doc) } as const
      requireCurrent(doc.layers.map(({ tiles: _tiles, ...settings }) => settings), from(recorded))
      const current = new Map(doc.layers.map((layer) => [layer.id, layer.tiles]))
      const layers = to(recorded).map((settings) => ({ ...settings, tiles: current.get(settings.id)! }))
      return { doc: { ...doc, schemaVersion: doc.schemaVersion === 1 ? 1 : layeredVersion(layers), layers }, recorded }
    }
    case 'paint-layer-presence': {
      const index = asInt(raw.index, '레이어 위치', 0)
      const type = raw.type
      let recorded: Extract<PaintChange, { type: 'paint-layer-presence' }>
      if (raw.before === null && raw.after !== null) recorded = { type, index, before: null, after: parseLayer(raw.after, canvas) }
      else if (raw.after === null && raw.before !== null) recorded = { type, index, before: parseLayer(raw.before, canvas), after: null }
      else throw new Error('레이어를 추가하거나 삭제할 값을 확인해 주세요.')
      const layers = [...doc.layers]
      const next = to<PaintLayer | null>(recorded)
      if (next) {
        if (index > layers.length || layers.some(({ id }) => id === next.id)) throw new Error('레이어를 추가할 위치나 ID를 확인해 주세요.')
        if (layers.length >= PAINT_MAX_LAYERS) throw new Error('레이어는 16개까지 넣을 수 있습니다.')
        await validatePaintTiles(blobs, canvas, next.tiles)
        layers.splice(index, 0, next)
      } else {
        requireCurrent(layers[index] ?? null, from<PaintLayer | null>(recorded))
        if (layers.length === 1) throw new Error('마지막 레이어는 지울 수 없습니다.')
        const [deleted] = layers.splice(index, 1)
        if (doc.redrawMask?.layerId === deleted.id) {
          if (!forward) throw new Error('이 레이어의 다시 그릴 마스크를 먼저 되돌려 주세요.')
          return {
            doc: { ...doc, layers, redrawMask: null },
            recorded: [{ type: 'paint-redraw-mask', before: doc.redrawMask, after: null }, recorded]
          }
        }
      }
      return { doc: { ...doc, layers }, recorded }
    }
    case 'paint-layout': {
      const recorded = { type: raw.type, before: parsePaintLayout(raw.before), after: parsePaintLayout(raw.after) } as const
      requireCurrent(doc.layout, from(recorded))
      return { doc: { ...doc, layout: to(recorded) }, recorded }
    }
    default:
      throw new Error('이 2D 그림 편집을 읽을 수 없습니다.')
  }
}
