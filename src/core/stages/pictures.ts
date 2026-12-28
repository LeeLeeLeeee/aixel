import { isDeepStrictEqual } from 'node:util'
import { finishImage } from '../methods/pixel/finishImage'
import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type ReferenceLayer } from '../methods/pixel/document'
import { modelPreview } from '../methods/pixel/mannequin'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { rigPartPicture } from '../methods/pixel/rigOverlay'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import { opaqueBox } from '../../shared/mannequinHandles'
import { DIRECTION_SETS, type Direction, type DirectionPicture } from '../../shared/rig'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../shared/kinds'
import type { CellPoint, FrameSheet } from '../../shared/stages'

export function pixelDocument(width: number, height: number, palette: string[], image?: BlobRef): PixelDocument {
  return {
    schemaVersion: PIXEL_SCHEMA_VERSION,
    width,
    height,
    palette,
    frames: [{ id: 'f1', durationMs: 100 }],
    tags: [],
    layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: image ? { f1: { image, x: 0, y: 0, z: 0 } } : {} }]
  }
}

export function reference(id: string, name: string, image: BlobRef, visible = true): ReferenceLayer {
  return { id, name, kind: 'reference', visible, image, x: 0, y: 0 }
}

export function body(asset: AssetHandle, doc: PixelDocument, dither?: Set<number>): Promise<Rgba> {
  return renderFrame(doc, { blobs: asset.blobs }, doc.frames[0].id, BODY_KINDS, false, dither)
}

/** One cut as it goes to the game: finished with the asset's 「마무리」 (M14b), the document left as drawn. */
export async function finishedKindPicture(asset: AssetHandle, doc: PixelDocument, frameId = doc.frames[0].id) {
  const image = await renderFrame(doc, { blobs: asset.blobs }, frameId, doc.finish?.kind === 'effect' ? PREVIEW_KINDS : BODY_KINDS, true)
  return finishImage(image, doc.palette, asset.meta.finish) as Rgba
}

export function pngUrl(bytes: Uint8Array): string
export function pngUrl(bytes: Uint8Array | null): string | null
export function pngUrl(bytes: Uint8Array | null): string | null {
  if (bytes === null) return null
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

/** Stages whose pictures show every cut on one sheet (흠 12): an effect is its cuts, not its first one. */
export const FRAME_SHEET_STAGES: readonly string[] = [EFFECT_FRAMES_STAGE, EFFECT_FINISH_STAGE]

export function frameSheet(doc: PixelDocument): FrameSheet {
  return { frameIds: doc.frames.map(({ id }) => id), width: doc.width, height: doc.height, columns: Math.ceil(Math.sqrt(doc.frames.length)) }
}

// The same visible cel inputs produce the same preview. Rig compositions still go through renderFrame.
function sameDrawing(a: PixelDocument, b: PixelDocument, i: number): boolean {
  if (a.width !== b.width || a.height !== b.height || a.layers.length !== b.layers.length) return false
  return a.layers.every((layer, j) => {
    const other = b.layers[j]
    if (layer.kind !== other.kind || layer.visible !== other.visible) return false
    if (!layer.visible || layer.kind === 'reference') return true
    if (layer.kind === 'rig-part' || other.kind === 'reference' || other.kind === 'rig-part') return false
    return layer.id === other.id && layer.orderOffset === other.orderOffset &&
      isDeepStrictEqual(layer.cels[a.frames[i].id], other.cels[b.frames[i].id])
  })
}

export async function frameChanges(asset: AssetHandle, base: PixelDocument | null, doc: PixelDocument) {
  const count = Math.max(doc.frames.length, base?.frames.length ?? 0)
  const cut = (source: PixelDocument | null, i: number) => source?.frames[i]
    ? renderFrame(source, asset, source.frames[i].id, PREVIEW_KINDS) : blankImage(1, 1)
  let changed = 0
  const cuts: number[] = []
  for (let i = 0; i < count; i++) {
    if (base?.frames[i] && doc.frames[i] && sameDrawing(base, doc, i)) continue
    const cells = countChangedCells(await cut(base, i), await cut(doc, i))
    if (!cells) continue
    changed += cells
    cuts.push(i + 1)
  }
  return { changedCells: changed, cuts }
}

/** Compare the played sequence as well as the rendered cells, including equal-length retimings. */
export async function touchChanges(asset: AssetHandle, base: PixelDocument, doc: PixelDocument) {
  const { changedCells, cuts } = await frameChanges(asset, base, doc)
  const before = new Map(base.frames.map((f, i) => [f.id, i]))
  const after = new Map(doc.frames.map((f, i) => [f.id, i]))
  const changes: string[] = []
  const n = doc.frames.length
  if (base.frames.length !== n) changes.push(`${base.frames.length}→${n}컷`)
  if (base.width !== doc.width || base.height !== doc.height) changes.push('크기 변경')
  const positions = doc.frames.flatMap(f => before.get(f.id) ?? [])
  if (positions.some((at, i) => i > 0 && at < positions[i - 1])) changes.push('순서 변경')
  const retimed = doc.frames.flatMap((f, i) => {
    const old = before.get(f.id) ?? (base.frames.length === n ? i : -1)
    return old >= 0 && base.frames[old].durationMs !== f.durationMs ? [i + 1] : []
  })
  if (retimed.length) {
    const seconds = (d: PixelDocument) => d.frames.reduce((ms, f) => ms + f.durationMs, 0) / 1000
    const from = seconds(base)
    const to = seconds(doc)
    const which = retimed.length === 1 ? `${retimed[0]}번 컷` : `${retimed.length}컷`
    changes.push(retimed.length === n && n === base.frames.length && from !== to
      ? `${n}컷 ${from}초→${to}초` : `${which} 시간 변경`)
  }
  const tags = new Map(base.tags.map(t => [t.name, t]))
  if (base.tags.length !== doc.tags.length || doc.tags.some((t, i) => {
    const old = base.tags[i]
    return old.name !== t.name || before.get(old.from) !== after.get(t.from) || before.get(old.to) !== after.get(t.to)
  })) changes.push('구간 변경')
  if (doc.tags.some(t => {
    const old = tags.get(t.name)
    return old && (t.repeat !== old.repeat || t.direction !== old.direction)
  })) changes.push('반복 변경')
  if (cuts.length) changes.push(`${cuts.length === 1 ? `${cuts[0]}번 컷` : `${cuts.length}컷`}에서 ${changedCells.toLocaleString()}칸 변경`)
  return { changedCells, cutChanges: changes.join(' · ') }
}

/** The size of `sheetPreview(doc)`. */
export function sheetSize(doc: PixelDocument): { width: number; height: number } {
  const { frameIds, width, height, columns } = frameSheet(doc)
  return { width: width * columns, height: height * Math.ceil(frameIds.length / columns) }
}

/** Every cut of `doc` on one sheet, laid out as `frameSheet(doc)`. */
export async function sheetPreview(doc: PixelDocument, ctx: { blobs: AssetHandle['blobs'] }): Promise<string> {
  const { frameIds, width, height, columns } = frameSheet(doc)
  const sheet = blankImage(width * columns, height * Math.ceil(frameIds.length / columns))
  for (const [i, id] of frameIds.entries()) {
    paste(sheet, await renderFrame(doc, ctx, id, PREVIEW_KINDS), i % columns * width, Math.floor(i / columns) * height)
  }
  return pngUrl(encodePng(sheet))
}

export async function preview(asset: AssetHandle, doc: PixelDocument): Promise<string> {
  const first = doc.layers[0]
  if (doc.layers.length === 1 && first.kind === 'reference') return pngUrl(await asset.blobs.get(first.image))
  const model = await modelPreview(doc, { blobs: asset.blobs })
  if (model) return pngUrl(encodePng(model))
  return pngUrl(encodePng(await renderFrame(doc, { blobs: asset.blobs }, doc.frames[0].id, PREVIEW_KINDS)))
}

/**
 * W75real2-02: a parts document in its part colours, so two cuts of one picture differ where a cell changes part; their
 * merged pictures are the same. Without parts, preview. W75recut2 리뷰 3: `ids` (partColorIds of both cuts) gives each
 * part one colour in both, though a part is missing from one or listed in another order.
 */
export async function partColorPreview(asset: AssetHandle, doc: PixelDocument, ids?: readonly string[]): Promise<string> {
  const picture = await rigPartPicture(doc, { blobs: asset.blobs }, false, ids)
  return picture ? pngUrl(encodePng(picture.image)) : preview(asset, doc)
}

/** The part ids of the cuts compared, each once, in the order they first appear. */
export function partColorIds(...docs: PixelDocument[]): string[] {
  const ids = docs.flatMap((doc) => doc.layers.flatMap((layer) => layer.kind === 'rig-part' ? layer.parts.map(({ id }) => id) : []))
  return [...new Set(ids)]
}

export function changedCells(a: Rgba, b: Rgba): CellPoint[] {
  const cells: CellPoint[] = []
  countChangedCells(a, b, cells)
  return cells
}

function countChangedCells(a: Rgba, b: Rgba, cells?: CellPoint[]): number {
  let count = 0
  // W61b: two cells read the same colour when both are clear, or all four bytes match (no colour words).
  const at = (image: Rgba, x: number, y: number): number => x < image.width && y < image.height ? (y * image.width + x) * 4 : -1
  const alpha = (image: Rgba, i: number): number => i < 0 ? 0 : image.data[i + 3]
  for (let y = 0; y < Math.max(a.height, b.height); y++) {
    for (let x = 0; x < Math.max(a.width, b.width); x++) {
      const i = at(a, x, y), j = at(b, x, y)
      const ai = alpha(a, i), bj = alpha(b, j)
      if (ai === 0 && bj === 0) continue
      if (ai !== bj || a.data[i] !== b.data[j] || a.data[i + 1] !== b.data[j + 1] || a.data[i + 2] !== b.data[j + 2]) {
        count++
        cells?.push({ x, y })
      }
    }
  }
  return count
}

function mirrored(image: Rgba): Rgba {
  const data = new Uint8Array(image.data.length)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = (y * image.width + x) * 4
      data.set(image.data.subarray(from, from + 4), (y * image.width + image.width - 1 - x) * 4)
    }
  }
  return { width: image.width, height: image.height, data }
}

/**
 * A 07 document's directions one by one, in the set's order with the base first. `setup` is the 06 (or 04) version
 * the directions were drawn from; without it the base and directions mirroring it are left out.
 */
export async function directionPictures(asset: AssetHandle, doc: PixelDocument, setup: PixelDocument | null, inputVersion?: number): Promise<DirectionPicture[] | null> {
  const directions = doc.directions
  if (!directions) return null
  const images = new Map<Direction, Rgba>()
  if (setup) images.set(directions.base, await body(asset, setup))
  for (const [name, frameId] of Object.entries(directions.drawn) as [Direction, string][]) {
    if (doc.frames.some(({ id }) => id === frameId)) images.set(name, await renderFrame(doc, { blobs: asset.blobs }, frameId, BODY_KINDS))
  }
  const out: DirectionPicture[] = []
  const preview = (image: Rgba) => {
    const box = opaqueBox(image)
    return { preview: pngUrl(encodePng(image)), size: box ? { height: box.bottom - box.top + 1, bottom: box.bottom } : undefined }
  }
  const base = images.get(directions.base)
  if (base) out.push({ direction: directions.base, kind: 'base', ...preview(base), inputVersion })
  for (const name of DIRECTION_SETS[directions.set].allowed) {
    if (name === directions.base) continue
    const drawn = directions.drawn[name] !== undefined ? images.get(name) : undefined
    if (drawn) {
      out.push({ direction: name, kind: 'drawn', ...preview(drawn), frameId: directions.drawn[name] })
      continue
    }
    const source = directions.flip[name]
    if (!source) continue
    const from = images.get(source)
    if (from) out.push({ direction: name, kind: 'flip', flipFrom: source, ...preview(mirrored(from)) })
  }
  return out
}
