import { PAINT_MAX_CANVAS } from '../../../shared/paint'
import type {
  PaintDocument, PaintLayer, PaintLayerSettings, PaintLayout, PaintPngRef, PaintPoint, PaintRect, PaintRedrawMask, PaintSize, PaintTile
} from '../../../shared/paint'
import { isBlobRef } from '../../blobs'
import { asArray, asBool, asInt, asRecord, asString } from '../../../shared/json'

export { PAINT_MAX_CANVAS }
export const PAINT_TILE_SIZE = 256
export const PAINT_MAX_LAYERS = 16

export function tileKey({ x, y }: PaintPoint): number {
  return y * (PAINT_MAX_CANVAS / PAINT_TILE_SIZE) + x
}

export function tileSize(canvas: PaintSize, { x, y }: PaintPoint): PaintSize {
  return {
    width: Math.min(PAINT_TILE_SIZE, canvas.width - x * PAINT_TILE_SIZE),
    height: Math.min(PAINT_TILE_SIZE, canvas.height - y * PAINT_TILE_SIZE)
  }
}

export function tilePoint(value: unknown, canvas: PaintSize): PaintPoint {
  const raw = asRecord(value, '타일')
  const x = asInt(raw.x, '타일 x', 0)
  const y = asInt(raw.y, '타일 y', 0)
  if (x >= Math.ceil(canvas.width / PAINT_TILE_SIZE) || y >= Math.ceil(canvas.height / PAINT_TILE_SIZE)) {
    throw new Error(`타일 (${x}, ${y})이 캔버스 밖에 있습니다.`)
  }
  return { x, y }
}

export function tileRows<T>(value: unknown, canvas: PaintSize, read: (raw: Record<string, unknown>) => T): (PaintPoint & T)[] {
  const rows = asArray(value, '타일 목록')
  const count = Math.ceil(canvas.width / PAINT_TILE_SIZE) * Math.ceil(canvas.height / PAINT_TILE_SIZE)
  if (rows.length > count) throw new Error(`이 캔버스에 타일을 ${count}개까지 넣을 수 있습니다.`)
  const seen = new Set<number>()
  return rows.map((row) => {
    const point = tilePoint(row, canvas)
    const key = tileKey(point)
    if (seen.has(key)) throw new Error(`타일 (${point.x}, ${point.y})이 겹칩니다.`)
    seen.add(key)
    return { ...point, ...read(asRecord(row, '타일')) }
  }).sort((a, b) => tileKey(a) - tileKey(b))
}

export function pngRef(value: unknown): PaintPngRef {
  if (!isBlobRef(value) || value.ext !== 'png') throw new Error('타일 PNG 참조를 확인해 주세요.')
  return { hash: value.hash, ext: 'png' }
}

export function parseTiles(value: unknown, canvas: PaintSize): PaintTile[] {
  return tileRows(value, canvas, (raw) => ({ png: pngRef(raw.png) }))
}

function speed(value: unknown, front: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (front ? 1 : 0) || value > (front ? 2.5 : 1)) {
    throw new Error('배경 겹의 빠르기를 확인해 주세요.')
  }
  return value
}

export function parseLayerSettings(value: unknown, height: number): PaintLayerSettings {
  const raw = asRecord(value, '레이어')
  const opacity = asInt(raw.opacity, '레이어 불투명도', 0)
  if (opacity > 255) throw new Error('레이어 불투명도는 0–255로 넣어 주세요.')
  if (raw.blend !== 'normal') throw new Error('레이어 합성은 일반 모드만 쓸 수 있습니다.')
  const name = asString(raw.name, '레이어 이름')
  if (!name.trim()) throw new Error('레이어 이름을 적어 주세요.')
  const layer: PaintLayerSettings = { id: asString(raw.id, '레이어 ID'), name, opacity, visible: asBool(raw.visible, '레이어 보임'), blend: 'normal' }
  if (raw.depth === undefined) return layer
  const depth = asRecord(raw.depth, '겹')
  const front = asBool(depth.front, '주인공 앞')
  const standingY = raw.standingY === undefined ? undefined : asInt(raw.standingY, '서는 선', 0)
  if (standingY !== undefined && (front || standingY >= height)) throw new Error('서는 선을 주인공 뒤쪽 겹의 그림 안에 놓아 주세요.')
  const before = standingY === undefined || raw.speedBeforeLine === undefined ? undefined : speed(raw.speedBeforeLine, front)
  return { ...layer, ...(standingY !== undefined && { standingY }), ...(before !== undefined && { speedBeforeLine: before }), depth: { front, speed: speed(depth.speed, front), repeat: asBool(depth.repeat, '옆으로 잇기') },
    initialSpeed: speed(raw.initialSpeed ?? depth.speed, front) }
}

export function parseLayer(value: unknown, canvas: PaintSize): PaintLayer {
  const raw = asRecord(value, '레이어')
  return { ...parseLayerSettings(raw, canvas.height), tiles: parseTiles(raw.tiles, canvas) }
}

export const layeredVersion = (layers: readonly PaintLayerSettings[]) => layers.some(({ standingY }) => standingY !== undefined) ? 3 : 2

export function parseRedrawMask(value: unknown, doc: Pick<PaintDocument, 'layers' | 'canvas'>): PaintRedrawMask | null {
  if (value === null) return null
  const raw = asRecord(value, '다시 그릴 마스크')
  const layerId = asString(raw.layerId, '마스크의 레이어 ID')
  if (!doc.layers.some(({ id }) => id === layerId)) throw new Error('다시 그릴 마스크의 레이어가 없습니다.')
  return { layerId, tiles: parseTiles(raw.tiles, doc.canvas) }
}

export function parseRect(value: unknown, label: string): PaintRect {
  const raw = asRecord(value, label)
  return {
    x: asInt(raw.x, `${label} x`), y: asInt(raw.y, `${label} y`),
    width: asInt(raw.width, `${label} 너비`, 1), height: asInt(raw.height, `${label} 높이`, 1)
  }
}

function point(value: unknown, label: string): PaintPoint {
  const raw = asRecord(value, label)
  return { x: asInt(raw.x, `${label} x`), y: asInt(raw.y, `${label} y`) }
}

function pair(value: unknown, label: string): [number, number] {
  const fields = asArray(value, label)
  if (fields.length !== 2) throw new Error(`${label}의 x, y 두 좌표를 넣어 주세요.`)
  return [asInt(fields[0], `${label} x`), asInt(fields[1], `${label} y`)]
}

export function parsePaintLayout(value: unknown): PaintLayout | null {
  if (value === null) return null
  const raw = asRecord(value, '종류별 배치')
  if (raw.kind === 'prop') {
    return {
      kind: 'prop', anchor: pair(raw.anchor, '소품 기준점'), collision: parseRect(raw.collision, '소품 충돌 영역'),
      lightAt: raw.lightAt === null ? null : pair(raw.lightAt, '소품 광원 위치')
    }
  }
  if (raw.kind === 'effect') return { kind: 'effect', anchor: point(raw.anchor, '이펙트 기준점') }
  throw new Error('소품이나 이펙트의 배치를 확인해 주세요.')
}

export function parsePaintDocument(value: unknown): PaintDocument {
  const raw = asRecord(value, '2D 그림 문서')
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2 && raw.schemaVersion !== 3) throw new Error(`2D 그림 문서의 형식 판 ${String(raw.schemaVersion)}을 읽을 수 없습니다.`)
  const size = asRecord(raw.canvas, '캔버스')
  const canvas = { width: asInt(size.width, '캔버스 너비', 1), height: asInt(size.height, '캔버스 높이', 1) }
  if (canvas.width > PAINT_MAX_CANVAS || canvas.height > PAINT_MAX_CANVAS) throw new Error('캔버스는 가로와 세로가 1–4096px이어야 합니다.')
  const rows = asArray(raw.layers, '레이어 목록')
  if (!rows.length || rows.length > PAINT_MAX_LAYERS) throw new Error('레이어는 1–16개여야 합니다.')
  const layers = rows.map((layer) => parseLayer(layer, canvas))
  if (new Set(layers.map(({ id }) => id)).size !== layers.length) throw new Error('레이어 ID가 겹칩니다.')
  if (raw.schemaVersion !== 1) {
    const back = layers.filter((layer) => !layer.depth?.front).length
    if (back < 1 || back > 4 || layers.length < 2 || layers.length - back > 1 || !layers[0].depth?.repeat ||
        layers.some((layer, i) => !layer.depth || layer.depth.front !== (i >= back) || !/^[a-z][a-z0-9_-]{0,47}$/.test(layer.id) ||
          !layer.visible || layer.opacity !== 255)) throw new Error('배경 겹은 뒤 1~4장과 앞 1장까지, 뒤에서 앞으로 놓아 주세요.')
  } else if (layers.some((layer) => layer.depth) || raw.source) throw new Error('배경 겹은 2판으로 저장해 주세요.')
  const exposed = raw.exposed === undefined ? null : asRecord(raw.exposed, '드러난 빈자리')
  const masks = exposed && Object.entries(exposed).map(([id, tiles]) => {
    if (!layers.some(layer => layer.id === id && layer.depth && !layer.depth.repeat && !layer.depth.front)) throw new Error('빈자리를 채울 겹이 없습니다.')
    return [id, parseTiles(tiles, canvas)]
  })
  const source = raw.source === undefined ? null : asRecord(raw.source, '나누기 원본')
  const width = source && asInt(source.width, '원본 너비', 1)
  if (width && width > canvas.width) throw new Error('원본이 배경보다 큽니다.')
  const selection = raw.selection === null ? null : parseTiles(raw.selection, canvas)
  return {
    schemaVersion: raw.schemaVersion === 1 ? 1 : layeredVersion(layers), canvas, layers, selection,
    ...(raw.pixel === true ? { pixel: true } : {}),
    ...(raw.schemaVersion === 1 && raw.originalSize === true ? { originalSize: true } : {}),
    ...(masks ? { exposed: Object.fromEntries(masks) } : {}),
    ...(source && width ? { source: { width, precise: asBool(source.precise, '도트 보존'), tiles: parseTiles(source.tiles, { width, height: canvas.height }) } } : {}),
    redrawMask: parseRedrawMask(raw.redrawMask, { canvas, layers }), layout: parsePaintLayout(raw.layout),
    ...(raw.clipped === undefined ? {} : { clipped: asArray(raw.clipped, '잘린 영역').map((rect) => parseRect(rect, '잘린 영역')) })
  }
}

export function paintVersionDocument(doc: PaintDocument): PaintDocument {
  return { ...doc, selection: null, redrawMask: null }
}
