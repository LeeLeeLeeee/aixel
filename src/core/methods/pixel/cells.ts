import type { BlobRef } from '../../blobs'
import { CellsChangedError } from '../../draftErrors'
import type { EditChange } from '../../edits'
import { asArray, asInt, asRecord, asString } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { blankImage, decodePng, encodePng, isHexColor, paste, pixelAt, setPixel, type Rgba } from '../../png'
import type { Cel, FxLayer, PixelDocument, PixelLayer } from './document'
import { editedDither } from './ditherMarks'
import type { CellEdit } from './tools/grid'

/** `before` is the colour the cell must have now (`null` = transparent). If any differs, nothing changes. */
export type { CellEdit }

/**
 * Pixel edit of one layer and frame. `celBefore`/`celAfter` are filled in when applied, so undo and redo put
 * back the exact picture (blobs are never deleted).
 */
export interface CellsChange {
  type: 'cells'
  layerId: string
  frameId: string
  cells: CellEdit[]
  dither?: true
  celBefore?: Cel | null
  celAfter?: Cel | null
}

export function parseCellsChange(value: unknown): CellsChange {
  const raw = asRecord(value, '칸 바꾸기')
  if (raw.type !== 'cells') throw new Error(`픽셀 방식이 모르는 바꾸기 종류: ${String(raw.type)}`)
  const cells = asArray(raw.cells, '칸 바꾸기 cells').map((c, i) => {
    const cell = asRecord(c, `cells[${i}]`)
    return { x: asInt(cell.x, `cells[${i}].x`), y: asInt(cell.y, `cells[${i}].y`), before: beforeColor(cell.before, `cells[${i}].before`), after: color(cell.after, `cells[${i}].after`) }
  })
  if (cells.length === 0) throw new Error('칸 바꾸기: 칸이 없습니다')
  const change: CellsChange = { type: 'cells', layerId: asString(raw.layerId, 'layerId'), frameId: asString(raw.frameId, 'frameId'), cells }
  if (raw.dither === true) change.dither = true
  if (raw.celBefore !== undefined) change.celBefore = raw.celBefore as Cel | null
  if (raw.celAfter !== undefined) change.celAfter = raw.celAfter as Cel | null
  return change
}

// A damaged source may have alpha. Keep it in the precondition while requiring opaque palette colors for new pixels.
function beforeColor(value: unknown, what: string): string | null {
  if (typeof value === 'string' && /^#[0-9a-f]{8}$/.test(value)) return value
  return color(value, what)
}

function color(value: unknown, what: string): string | null {
  if (value === null) return null
  if (!isHexColor(value)) throw new Error(`${what}: #rrggbb(소문자)나 null이 아닙니다`)
  return value
}

export async function applyCellsChange(
  doc: PixelDocument,
  input: unknown,
  ctx: MethodContext,
  direction: 'forward' | 'backward'
): Promise<{ doc: PixelDocument; recorded: EditChange }> {
  const change = parseCellsChange(input)
  const layerIndex = doc.layers.findIndex((l) => l.id === change.layerId)
  const layer = doc.layers[layerIndex]
  if (!layer) throw new Error(`없는 레이어: ${change.layerId}`)
  if (layer.kind !== 'pixel' && layer.kind !== 'fx') throw new Error(`${layer.kind} 레이어는 칸으로 고치지 않습니다: ${layer.name}`)
  if (!doc.frames.some((f) => f.id === change.frameId)) throw new Error(`없는 프레임: ${change.frameId}`)
  const current = layer.cels[change.frameId] ?? null

  if (change.celAfter !== undefined) return replay(doc, layerIndex, layer, change, current, direction)
  if (direction === 'backward') throw new Error('기록되지 않은 칸 바꾸기는 되돌릴 수 없습니다')

  const palette = new Set(doc.palette)
  const outside = change.cells.filter((c) => c.after !== null && !palette.has(c.after))
  if (outside.length > 0) throw new Error(`팔레트 밖 색은 쓸 수 없습니다: ${[...new Set(outside.map((c) => c.after))].join(', ')}`)
  for (const c of change.cells) {
    if (c.x < 0 || c.y < 0 || c.x >= doc.width || c.y >= doc.height) throw new Error(`캔버스 밖 칸: (${c.x}, ${c.y})`)
  }
  let cel = current ?? { image: { hash: '', ext: 'png' }, x: 0, y: 0, z: 0 }
  let image = current ? decodePng(await ctx.blobs.get(current.image)) : blankImage(doc.width, doc.height)
  if (change.cells.some((c) => !insideCel(image, cel, c.x, c.y))) {
    // A cel cut to its picture (as .aseprite stores them) grows to hold both its old picture and the new cells,
    // so pixels it had outside the canvas are kept.
    const widened = widen(image, cel, change.cells)
    image = widened.image
    cel = { ...cel, x: widened.x, y: widened.y }
  }
  const mismatched: string[] = []
  for (const c of change.cells) {
    const now = insideCel(image, cel, c.x, c.y) ? pixelAt(image, c.x - cel.x, c.y - cel.y) : null
    if (now !== c.before) mismatched.push(`(${c.x}, ${c.y}) 지금 ${now ?? '투명'}`)
  }
  if (mismatched.length > 0) throw new CellsChangedError(`칸의 지금 색이 before와 달라 아무것도 바꾸지 않았습니다: ${mismatched.slice(0, 8).join(', ')}`)
  for (const c of change.cells) setPixel(image, c.x - cel.x, c.y - cel.y, c.after)
  const ref: BlobRef = await ctx.blobs.put(encodePng(image), 'png')
  const next: Cel = { image: ref, x: cel.x, y: cel.y, z: cel.z }
  if (current?.overdraw) next.overdraw = current.overdraw.map(rule => ({
    ...rule, cells: rule.cells.map(({ x, y }) => ({ x: x + current.x - cel.x, y: y + current.y - cel.y }))
  }))
  const local = change.cells.map((c) => ({ ...c, x: c.x - cel.x, y: c.y - cel.y }))
  const dither = editedDither(current?.dither, local, change.dither, (current?.x ?? cel.x) - cel.x, (current?.y ?? cel.y) - cel.y)
  if (dither) next.dither = dither
  return {
    doc: withCel(doc, layerIndex, layer, change.frameId, next),
    recorded: { ...change, celBefore: current, celAfter: next } as CellsChange
  }
}

function insideCel(image: Rgba, cel: Cel, x: number, y: number): boolean {
  const lx = x - cel.x
  const ly = y - cel.y
  return lx >= 0 && ly >= 0 && lx < image.width && ly < image.height
}

function widen(image: Rgba, cel: Cel, cells: CellEdit[]): { image: Rgba; x: number; y: number } {
  const xs = [cel.x, cel.x + image.width - 1, ...cells.map((c) => c.x)]
  const ys = [cel.y, cel.y + image.height - 1, ...cells.map((c) => c.y)]
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  const out = blankImage(Math.max(...xs) - x + 1, Math.max(...ys) - y + 1)
  paste(out, image, cel.x - x, cel.y - y, undefined, true)
  return { image: out, x, y }
}

function replay(
  doc: PixelDocument,
  layerIndex: number,
  layer: PixelLayer | FxLayer,
  change: CellsChange,
  current: Cel | null,
  direction: 'forward' | 'backward'
): { doc: PixelDocument; recorded: EditChange } {
  const from = direction === 'forward' ? change.celBefore ?? null : change.celAfter ?? null
  const to = direction === 'forward' ? change.celAfter ?? null : change.celBefore ?? null
  if (JSON.stringify(current) !== JSON.stringify(from)) throw new Error(`셀 그림이 기록과 달라 ${direction === 'forward' ? '다시 할' : '되돌릴'} 수 없습니다: ${layer.name}`)
  return { doc: withCel(doc, layerIndex, layer, change.frameId, to), recorded: change }
}

function withCel(doc: PixelDocument, layerIndex: number, layer: PixelLayer | FxLayer, frameId: string, cel: Cel | null): PixelDocument {
  const cels = { ...layer.cels }
  if (cel === null) delete cels[frameId]
  else cels[frameId] = cel
  const layers = [...doc.layers]
  layers[layerIndex] = { ...layer, cels }
  return { ...doc, layers }
}
