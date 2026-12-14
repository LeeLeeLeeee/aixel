/**
 * 2판 2-1: the 05 관절 and 06 부위 stage pictures show what the stage is about, drawn the way the 모형 editor draws its
 * guide: 05 gets the bones as blue lines and the joints as white cells (the colours of the run comparison's joints), 06 gets each part's cells tinted in its guide
 * colour. Only the stage screen's pictures use these; the documents and the exports are not changed.
 */
import { guideColor } from '../../../shared/mannequinModel'
import { buildGuideCutInput, hiddenGuideSpans } from '../../../shared/partGuides'
import { decodePng, type Rgba } from '../../png'
import type { MethodContext } from '../../method'
import type { PixelDocument, RigPartLayer, RigSkeleton } from './document'
import type { RunRigSnapshot } from '../../../shared/runs'
import type { PartGuide } from '../../../shared/stages'
import type { PoseHiddenPart } from '../../../shared/characterTasks'
import { PREVIEW_KINDS, renderFrame, rigDrawOrder } from './render'
import { rigSlotIds } from './rigFolderIo'

/** The part index (in `layer.parts`) drawn on top at each cell of a cut, or -1. */
export function partOwners(layer: RigPartLayer, frameId: string, images: ReadonlyMap<string, Rgba>, width: number, height: number): Int32Array {
  const ids = layer.parts.map(({ id }) => id)
  const index = new Map(ids.map((id, i) => [id, i]))
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const top = new Int32Array(width * height).fill(-1)
  for (const place of rigDrawOrder(ids, layer.frames[frameId] ?? [])) {
    const shape = shapes.get(place.shapeId)
    const image = shape && images.get(shape.image.hash)
    if (!image) continue
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] === 0) continue
      const cx = place.x + x, cy = place.y + y
      if (cx >= 0 && cy >= 0 && cx < width && cy < height) top[cy * width + cx] = index.get(place.partId) ?? -1
    }
  }
  return top
}

/** The setup cells covered by parts in front, including transparent cells the editor can paint. */
export async function hiddenPartGuides(doc: PixelDocument, ctx: MethodContext, stageId = '06-parts'): Promise<PoseHiddenPart[]> {
  const layer = doc.layers.find((item): item is RigPartLayer => item.kind === 'rig-part')
  const frame = doc.frames[0]?.id
  if (!layer?.parts.length || !frame) return []
  const { width, height } = doc
  const shapes = new Map(layer.shapes.map(({ id, image }) => [id, image]))
  const covered = new Uint8Array(width * height)
  const guides = new Map<string, PoseHiddenPart>()
  const order = rigDrawOrder(layer.parts.map(({ id }) => id), layer.frames[frame] ?? [])
  const ids = order.map(({ partId }) => partId)
  const input = stageId === '06-parts' ? buildGuideCutInput(layer.guides, rigSlotIds(layer)) : undefined
  for (const place of order.reverse()) {
    const blob = shapes.get(place.shapeId)
    if (!blob) continue
    const image = decodePng(await ctx.blobs.get(blob))
    const spans: PoseHiddenPart['spans'] = []
    const add = (x: number, y: number, painted: boolean) => {
      const last = spans.at(-1)
      if (last && last.y === y && last.x + last.width === x && last.painted === painted) last.width++
      else spans.push({ x, y, width: 1, painted })
    }
    const ink = (x: number, y: number) => {
      const lx = x - place.x, ly = y - place.y
      return lx >= 0 && ly >= 0 && lx < image.width && ly < image.height &&
        image.data[(ly * image.width + lx) * 4 + 3] !== 0
    }
    const hidden = hiddenGuideSpans(input, ids, place.partId,
      (_id, x, y) => x < width && y < height && covered[y * width + x] !== 0)
    for (const [y, x0, x1] of hidden ?? []) for (let x = x0; x <= x1; x++) add(x, y, ink(x, y))
    for (let y = Math.max(0, place.y); y < Math.min(height, place.y + image.height); y++) {
      for (let x = Math.max(0, place.x); x < Math.min(width, place.x + image.width); x++) {
        const cell = y * width + x
        const painted = ink(x, y)
        if (!hidden && covered[cell]) add(x, y, painted)
        if (painted) covered[cell] = 1
      }
    }
    if (spans.length) guides.set(place.partId, { id: place.partId, spans })
  }
  return layer.parts.flatMap(({ id }) => guides.get(id) ?? [])
}

/** Each owned cell half its picture colour and half its part's guide colour, as the 모형 guide over the picture. */
export function tintParts(picture: Rgba, owners: Int32Array, partCount: number): Rgba {
  const out = { width: picture.width, height: picture.height, data: new Uint8Array(picture.data) }
  for (let i = 0; i < owners.length; i++) {
    if (owners[i] < 0 || out.data[i * 4 + 3] === 0) continue
    const hex = guideColor(owners[i], partCount)
    const rgb = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))
    for (let c = 0; c < 3; c++) out.data[i * 4 + c] = Math.round((out.data[i * 4 + c] + rgb[c]) / 2)
  }
  return out
}

// W66 U20: the lines were light and half over the picture, so they went missing on a light picture. They are now the
// run comparison's colours (`.joint-overlay` in stage.css), drawn whole: blue lines, white joints.
const BONE: readonly number[] = [0x7c, 0xc8, 0xff]
const JOINT: readonly number[] = [255, 255, 255]

/** The bones as blue lines from each joint to its parent's, then the joints as white cells. */
export function drawBones(picture: Rgba, skeleton: RigSkeleton): Rgba {
  const out = { width: picture.width, height: picture.height, data: new Uint8Array(picture.data) }
  const at = (x: number, y: number): number => x >= 0 && y >= 0 && x < out.width && y < out.height ? (y * out.width + x) * 4 : -1
  const pivots = new Map(skeleton.bones.map((bone) => [bone.id, bone.pivot]))
  for (const bone of skeleton.bones) {
    const from = bone.parent ? pivots.get(bone.parent) : undefined
    if (!from) continue
    const steps = Math.max(Math.abs(bone.pivot.x - from.x), Math.abs(bone.pivot.y - from.y))
    for (let s = 1; s < steps; s++) {
      const p = at(Math.round(from.x + (bone.pivot.x - from.x) * s / steps), Math.round(from.y + (bone.pivot.y - from.y) * s / steps))
      if (p < 0) continue
      out.data.set([...BONE, 255], p)
    }
  }
  for (const { pivot } of skeleton.bones) {
    const p = at(Math.round(pivot.x), Math.round(pivot.y))
    if (p >= 0) out.data.set([...JOINT, 255], p)
  }
  return out
}

/**
 * W66 리뷰 10: the joints of a 05 document as the stage screen draws them over its picture (`JointOverlay`, the
 * outlined dots and lines a 관절 run's result shows), instead of baking them into the picture.
 */
export function jointSnapshot(doc: PixelDocument): RunRigSnapshot | null {
  const layer = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part')
  const skeleton = layer?.skeleton
  if (!layer || !skeleton?.bones.length) return null
  return {
    width: doc.width, height: doc.height,
    bones: skeleton.bones.map(({ id, parent, pivot }) => ({ id, parent, pivot })),
    ikEnds: Object.entries(skeleton.ik ?? {}).map(([id, { bones, end }]) => ({ id, boneId: bones[1], point: end })),
    tips: skeleton.tips ?? {},
    partCount: layer.parts.length
  }
}

/**
 * The first cut with its part colours and, for the main picture, the cells under each legend entry. `ids` (W75recut2
 * 리뷰 3): colour each part by its place in this list instead of in the document, so two cuts share colours by part.
 */
export async function rigPartPicture(doc: PixelDocument, ctx: MethodContext, withGuide: boolean, ids?: readonly string[]): Promise<{ image: Rgba; guide: PartGuide[] } | null> {
  const layer = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part')
  const frameId = doc.frames[0]?.id
  if (!layer?.parts.length || !frameId) return null
  const picture = await renderFrame(doc, ctx, frameId, PREVIEW_KINDS)
  const images = new Map<string, Rgba>()
  for (const place of layer.frames[frameId] ?? []) {
    const shape = layer.shapes.find(({ id }) => id === place.shapeId)
    if (shape && !images.has(shape.image.hash)) images.set(shape.image.hash, decodePng(await ctx.blobs.get(shape.image)))
  }
  const owners = partOwners(layer, frameId, images, doc.width, doc.height)
  const guide = withGuide ? layer.parts.map(({ id }, index): PartGuide => ({
    id, color: guideColor(index, layer.parts.length), spans: []
  })) : []
  if (withGuide) {
    for (let y = 0; y < doc.height; y++) {
      let x = 0
      while (x < doc.width) {
        const start = x
        const index = owners[y * doc.width + x]
        while (++x < doc.width && owners[y * doc.width + x] === index) {
          // Extend this span to the next part boundary.
        }
        guide[index]?.spans.push({ x: start, y, width: x - start })
      }
    }
  }
  if (ids) {
    const place = layer.parts.map(({ id }) => ids.indexOf(id))
    return { image: tintParts(picture, owners.map((index) => index < 0 ? index : place[index] ?? -1), ids.length), guide }
  }
  return { image: tintParts(picture, owners, layer.parts.length), guide }
}
