/**
 * W60m (audit-w60k 상 3): a rig motion built again on a new 기준 그림 keeps the cells a person painted on its cuts.
 * The painted cells are read from the old draft's human edits (shape by shape, relative to each shape's pivot), put
 * back on the new build's shape of the same id where the new 기준 left the cell as it was, and asked about (손질 유지 /
 * 새 기준) where the new 기준 changed the same cell.
 */
import { join } from 'node:path'
import type { HandConflictView } from '../../shared/motions'
import type { AssetHandle } from '../asset'
import { applyValueChange, isValueChange, type EditChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { rm } from 'node:fs/promises'
import type { JsonValue } from '../../shared/json'
import { pixelMethod } from '../methods/pixel'
import type { PixelDocument, RigPartLayer, RigShape } from '../methods/pixel/document'
import { findRigLayer, paintShape } from '../methods/pixel/rigChanges'
import { decodePng, pixelAt, type Rgba } from '../png'
import { documentHash, type DraftFile, type StageStore } from '../stage'

/** A painted cell, relative to the shape's pivot: the colour before the person's first edit and after the last. */
interface HandCell { x: number; y: number; before: string | null; after: string | null }
/**
 * W60m 리뷰 3: the shape the cells were painted on, as built (before any hand edit). A new build whose part picture
 * has the same size puts the cells at the same cells of the picture (its pivot moves when only the joint moved);
 * a picture of another size is lined up by the pivot.
 */
interface ShapeBase { pivot: { x: number; y: number }; width: number; height: number }
export interface HandShape { shapeId: string; partId: string; cells: HandCell[]; base?: ShapeBase }

/** A shape whose painted cells the new 기준 also changed: the cells relative to the shape's pivot. */
interface CarryConflict { shapeId: string; cells: { x: number; y: number; hand: string | null; base: string | null }[]; base?: ShapeBase }
interface ConflictFile { draftCreatedAt: string; shapes: CarryConflict[]; carried?: number; lost?: number }

const conflictPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'hand-conflicts.json')
const pivotOf = (shape: RigShape): { x: number; y: number } => shape.pivot ?? { x: 0, y: 0 }
const at = (image: Rgba, x: number, y: number): string | null =>
  x >= 0 && y >= 0 && x < image.width && y < image.height ? pixelAt(image, x, y) : null

/** The documents before and after each edit of the draft, oldest first. */
async function editSteps(stage: StageStore<PixelDocument>, asset: AssetHandle, draft: DraftFile<PixelDocument>) {
  const steps: { author: string; before: PixelDocument; after: PixelDocument }[] = []
  let after = draft.document
  for (const id of [...draft.history.done].reverse()) {
    const edit = await stage.readEdit(id)
    let before = after
    for (const change of [...edit.changes].reverse()) {
      before = isValueChange(change) ? applyValueChange(before, change, 'backward')
        : (await pixelMethod.applyChange(before, change, { blobs: asset.blobs }, 'backward')).doc
    }
    steps.unshift({ author: edit.author, before, after })
    after = before
  }
  return steps
}

/** The cells people painted on the draft's rig shapes, shape by shape (cells put back as they were drop out). */
export async function handPaint(stage: StageStore<PixelDocument>, asset: AssetHandle, draft: DraftFile<PixelDocument>): Promise<HandShape[]> {
  const shapes = new Map<string, { partId: string; cells: Map<string, HandCell>; base: ShapeBase }>()
  const images = new Map<string, Rgba>()
  const image = async (shape: RigShape): Promise<Rgba> => {
    const found = images.get(shape.image.hash)
    if (found) return found
    const decoded = decodePng(await asset.blobs.get(shape.image))
    images.set(shape.image.hash, decoded)
    return decoded
  }
  for (const step of await editSteps(stage, asset, draft)) {
    if (step.author !== 'human') continue
    const before = findRigLayer(step.before)
    const after = findRigLayer(step.after)
    if (!before || !after) continue
    const was = new Map(before.shapes.map((shape) => [shape.id, shape]))
    for (const shape of after.shapes) {
      const old = was.get(shape.id)
      if (!old || old.image.hash === shape.image.hash) continue
      const [a, b] = [await image(old), await image(shape)]
      const [pa, pb] = [pivotOf(old), pivotOf(shape)]
      const entry = shapes.get(shape.id) ?? { partId: shape.partId, cells: new Map<string, HandCell>(), base: { pivot: pivotOf(old), width: a.width, height: a.height } }
      shapes.set(shape.id, entry)
      const x0 = Math.min(-pa.x, -pb.x), y0 = Math.min(-pa.y, -pb.y)
      const x1 = Math.max(a.width - pa.x, b.width - pb.x), y1 = Math.max(a.height - pa.y, b.height - pb.y)
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const from = at(a, x + pa.x, y + pa.y)
          const to = at(b, x + pb.x, y + pb.y)
          if (from === to) continue
          const key = `${x},${y}`
          const cell = entry.cells.get(key)
          if (cell) cell.after = to
          else entry.cells.set(key, { x, y, before: from, after: to })
        }
      }
    }
  }
  return [...shapes].flatMap(([shapeId, { partId, cells, base }]) => {
    const kept = [...cells.values()].filter((cell) => cell.before !== cell.after)
    return kept.length ? [{ shapeId, partId, cells: kept, base }] : []
  })
}

/**
 * W60m 리뷰 2: the 손질 of the conflicts not chosen yet on this draft, to go on the next build with the painted cells
 * (the hand colour over the colour the build drew there).
 */
export async function pendingHand(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<HandShape[]> {
  const conflicts = (await readCarry(stage, draft))?.shapes ?? []
  return conflicts.map(({ shapeId, cells, base }) => ({
    shapeId, partId: '', ...(base && { base }), cells: cells.map(({ x, y, hand, base: drawn }) => ({ x, y, before: drawn, after: hand }))
  }))
}

/**
 * Puts the painted cells on `document` (a new build): a cell goes back where the new shape still has the colour it
 * had before the person painted it; where the new 기준 changed it too, it is a conflict. Cells that cannot go back
 * (the shape is gone, the colour left the palette, the cell is outside the shape) are counted as lost.
 */
export async function carryHandPaint(asset: AssetHandle, document: PixelDocument, hand: HandShape[]): Promise<{
  document: PixelDocument; changes: EditChange[]; conflicts: CarryConflict[]; carried: number; lost: number
}> {
  const start = findRigLayer(document)
  if (!start || !hand.length) return { document, changes: [], conflicts: [], carried: 0, lost: 0 }
  const index = document.layers.indexOf(start)
  const palette = new Set(document.palette)
  let doc = document
  let lost = 0
  let carried = 0
  const conflicts: CarryConflict[] = []
  for (const { shapeId, cells, base: painted } of hand) {
    const layer = doc.layers[index] as RigPartLayer
    const shape = layer.shapes.find(({ id }) => id === shapeId)
    if (!shape) { lost += cells.length; continue }
    const image = decodePng(await asset.blobs.get(shape.image))
    const pivot = pivotOf(shape)
    // The same part picture size: the same cells of the picture, wherever the joint went (리뷰 3).
    const origin = painted && painted.width === image.width && painted.height === image.height ? painted.pivot : pivot
    const apply: { x: number; y: number; before: string | null; after: string | null }[] = []
    const clash: CarryConflict['cells'] = []
    for (const cell of cells) {
      const x = cell.x + origin.x, y = cell.y + origin.y
      const inside = x >= -1 && y >= -1 && x <= image.width && y <= image.height
      if (!inside || (cell.after !== null && !palette.has(cell.after))) { lost += 1; continue }
      const base = at(image, x, y)
      if (base === cell.after) continue
      if (base === cell.before) apply.push({ x, y, before: base, after: cell.after })
      else clash.push({ x: x - pivot.x, y: y - pivot.y, hand: cell.after, base })
    }
    if (clash.length) conflicts.push({ shapeId, cells: clash, base: { pivot, width: image.width, height: image.height } })
    if (!apply.length) continue
    carried += apply.length
    for (const change of await paintShape(doc, { blobs: asset.blobs }, layer.id, shapeId, apply, { mode: 'motion', growOutline: true })) {
      if (!isValueChange(change)) throw new Error('지원하지 않는 리그 변경입니다')
      doc = applyValueChange(doc, change, 'forward')
    }
  }
  if (doc === document) return { document, changes: [], conflicts, carried, lost }
  const change: EditChange = { type: 'value', path: ['layers', index], before: start as unknown as JsonValue, after: doc.layers[index] as unknown as JsonValue }
  return { document: doc, changes: [change], conflicts, carried, lost }
}

/** Keeps what the carry did on the draft just made (or drops the old record when nothing was painted). */
export async function writeHandCarry(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>, carry: { conflicts: CarryConflict[]; carried: number; lost: number }): Promise<void> {
  if (!carry.conflicts.length && !carry.carried && !carry.lost) {
    await rm(conflictPath(stage), { force: true })
    return
  }
  const file: ConflictFile = { draftCreatedAt: draft.createdAt, shapes: carry.conflicts, carried: carry.carried, lost: carry.lost }
  await writeJsonAtomic(conflictPath(stage), file)
}

async function readCarry(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<ConflictFile | null> {
  if (!draft || !await exists(conflictPath(stage))) return null
  const file = await readJson(conflictPath(stage)) as ConflictFile
  return file.draftCreatedAt === draft.createdAt ? file : null
}

/** What the last rebuild put back (cells) and could not (lost), while the draft is that rebuild's. */
export async function handCarryView(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<{ cells: number; lost: number } | null> {
  const file = await readCarry(stage, draft)
  return file && (file.carried || file.lost) ? { cells: file.carried ?? 0, lost: file.lost ?? 0 } : null
}

/** The conflicts still to choose on this draft, with the part's name and the cuts that show the shape. */
export async function handConflictView(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<HandConflictView[]> {
  const conflicts = (await readCarry(stage, draft))?.shapes ?? []
  const layer = draft && findRigLayer(draft.document)
  if (!layer) return []
  return conflicts.map(({ shapeId, cells }) => {
    const shape = layer.shapes.find(({ id }) => id === shapeId)
    const part = layer.parts.find(({ id }) => id === shape?.partId)
    const cuts = draft.document.frames.flatMap(({ id }, i) => layer.frames[id]?.some((p) => p.shapeId === shapeId) ? [i + 1] : [])
    return { shapeId, part: part?.name ?? shape?.partId ?? shapeId, cuts, cells: cells.length }
  })
}

/**
 * 「고른 대로 정하기」: the painted cells of the shapes the person keeps go on the draft as one edit of theirs; the rest
 * stay as the new 기준 drew them. A cell changed since (by hand or undo) is left as it is now.
 */
export async function resolveHandConflicts(stage: StageStore<PixelDocument>, asset: AssetHandle, keep: string[]): Promise<void> {
  const draft = await stage.readDraft()
  const file = await readCarry(stage, draft)
  const conflicts = file?.shapes ?? []
  if (!file || !conflicts.length) throw new Error('고를 손질이 없습니다. 동작을 다시 읽어 주세요.')
  const layer = findRigLayer(draft.document)
  if (!layer) throw new Error('리그 레이어가 없습니다')
  const index = draft.document.layers.indexOf(layer)
  let doc = draft.document
  for (const { shapeId, cells } of conflicts.filter(({ shapeId }) => keep.includes(shapeId))) {
    const now = doc.layers[index] as RigPartLayer
    const shape = now.shapes.find(({ id }) => id === shapeId)
    if (!shape) continue
    const image = decodePng(await asset.blobs.get(shape.image))
    const pivot = pivotOf(shape)
    const apply = cells.map((cell) => ({ ...cell, x: cell.x + pivot.x, y: cell.y + pivot.y }))
      .filter((cell) => cell.x >= -1 && cell.y >= -1 && cell.x <= image.width && cell.y <= image.height &&
        at(image, cell.x, cell.y) === cell.base && cell.hand !== cell.base)
      .map(({ x, y, base, hand }) => ({ x, y, before: base, after: hand }))
    if (!apply.length) continue
    for (const change of await paintShape(doc, { blobs: asset.blobs }, now.id, shapeId, apply, { mode: 'motion', growOutline: true })) {
      if (!isValueChange(change)) throw new Error('지원하지 않는 리그 변경입니다')
      doc = applyValueChange(doc, change, 'forward')
    }
  }
  if (doc !== draft.document) {
    await stage.saveEdit({
      author: 'human', reason: '손질 유지', baseHash: documentHash(draft.document),
      changes: [{ type: 'value', path: ['layers', index], before: layer as unknown as JsonValue, after: doc.layers[index] as unknown as JsonValue }]
    })
  }
  await writeJsonAtomic(conflictPath(stage), { ...file, shapes: [] })
}
