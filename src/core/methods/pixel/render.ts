import type { MethodContext } from '../../method'
import { hashJson, sha256 } from '../../hash'
import { blankImage, decodePng, paste, pastePixel, pixelAt, setPixel, type Rgba } from '../../png'
import { celOverdraw } from './celOverdraw'
import { placeDither } from './ditherMarks'
import type { Point } from './tools/grid'
import type { BlobRef } from '../../blobs'
import { isLegacyGroundShadow, type LayerKind, type PixelDocument, type RigPartLayer } from './document'

interface Drawable {
  layerIndex: number
  order: [number, number]
  image: BlobRef | Rgba
  x: number
  y: number
  swap?: Record<string, string>
  dither?: readonly Point[]
}

/**
 * Where a cel sits in a frame's drawing order: layer index plus the cel's `z`; on a tie the smaller `z` goes
 * first (Aseprite's rule). The editor's layer order uses the same key, so it shows what the PNG shows.
 */
export function celDrawOrder(index: number, z: number): [number, number] {
  return [index + z, z]
}

export function compareDrawOrder(a: [number, number], b: [number, number]): number {
  return a[0] - b[0] || a[1] - b[1]
}

/**
 * A cut's placements bottom first: by (index in the part list + z, z), the key partrig uses for layer number and
 * cel z. Parts not in the list go last; equal keys keep their order.
 */
export function rigDrawOrder<P extends { partId: string; z: number }>(partIds: string[], placements: P[]): P[] {
  const index = new Map(partIds.map((id, i) => [id, i]))
  const key = (p: P): [number, number] => [(index.get(p.partId) ?? partIds.length) + p.z, p.z]
  return [...placements].sort((a, b) => compareDrawOrder(key(a), key(b)))
}

export function cutCleanupSource(layer: RigPartLayer, frameId: string): string {
  const parts = layer.parts.map(({ id }) => id)
  const body = new Set(layer.parts.filter(({ role }) => role !== 'fx').map(({ id }) => id))
  const shapes = new Map(layer.shapes.map(({ id, image }) => [id, image]))
  const placements = (layer.frames[frameId] ?? []).filter(({ partId }) => body.has(partId))
  return hashJson(rigDrawOrder(parts, placements).map((p) => [p, shapes.get(p.shapeId)]))
}

export function currentCutCleanup(layer: RigPartLayer, frameId: string) {
  const cleanup = layer.cutCleanup?.[frameId]
  return cleanup && cleanup.source === cutCleanupSource(layer, frameId) ? cleanup : undefined
}

async function cleanedRig(
  doc: PixelDocument, ctx: MethodContext, layer: RigPartLayer, frameId: string, preserveAlpha: boolean, marks?: Set<number>
): Promise<Rgba | null> {
  const cells = currentCutCleanup(layer, frameId)?.cells
  if (!cells?.length) return null
  const flat = blankImage(doc.width, doc.height)
  const body = blankImage(doc.width, doc.height)
  const fx = blankImage(doc.width, doc.height)
  const covered = new Set<number>()
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const parts = new Map(layer.parts.map((part) => [part.id, part]))
  for (const p of rigDrawOrder([...parts.keys()], layer.frames[frameId] ?? [])) {
    const shape = shapes.get(p.shapeId)
    if (!shape) continue
    const image = decodePng(await ctx.blobs.get(shape.image))
    const effect = parts.get(p.partId)?.role === 'fx'
    paste(effect ? fx : body, image, p.x, p.y, p.swap, preserveAlpha)
    paste(flat, image, p.x, p.y, p.swap, preserveAlpha)
    if (marks) drawDither(marks, flat, image, p.x, p.y, shape.dither)
    cells.forEach(({ x, y }, i) => {
      const dx = x - p.x, dy = y - p.y
      if (dx < 0 || dy < 0 || dx >= image.width || dy >= image.height || pixelAt(image, dx, dy) === null) return
      if (effect) covered.add(i)
      else covered.delete(i)
    })
  }
  cells.forEach(({ x, y, before, after }, i) => {
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height || covered.has(i) || pixelAt(body, x, y) !== before) return
    marks?.delete(y * doc.width + x)
    if (after === null) {
      const at = (y * doc.width + x) * 4
      flat.data.set(fx.data.subarray(at, at + 4), at)
    } else setPixel(flat, x, y, after)
  })
  return flat
}

function drawDither(marks: Set<number>, canvas: Rgba, image: Rgba, x: number, y: number, dither?: readonly Point[]): void {
  for (const i of marks) {
    const dx = i % canvas.width - x, dy = Math.floor(i / canvas.width) - y
    if (dx >= 0 && dy >= 0 && dx < image.width && dy < image.height && pixelAt(image, dx, dy) !== null) marks.delete(i)
  }
  for (const i of placeDither(dither, x, y, canvas.width, canvas.height) ?? []) {
    const dx = i % canvas.width - x, dy = Math.floor(i / canvas.width) - y
    // A mark outside its own picture marks nothing.
    if (dx >= 0 && dy >= 0 && dx < image.width && dy < image.height && pixelAt(image, dx, dy) !== null) marks.add(i)
  }
}

/** W61b: decoded blob pictures by the hash of the bytes read, read only by `paste` and the dither marks. */
const decodedBlobs = new Map<string, Rgba>()
/** At most this many bytes of decoded pictures are kept; the longest unused go first. */
const DECODED_BYTES = 64 * 1024 * 1024
let decodedBytes = 0

async function blobImage(ctx: MethodContext, ref: BlobRef): Promise<Rgba> {
  // The bytes are still read every time; only the decoding of the same bytes is kept.
  const bytes = await ctx.blobs.get(ref)
  const key = sha256(bytes)
  let image = decodedBlobs.get(key)
  if (image) decodedBlobs.delete(key)
  else {
    image = decodePng(bytes)
    // A picture bigger than the whole budget is never kept.
    if (image.data.length > DECODED_BYTES) return image
    decodedBytes += image.data.length
  }
  decodedBlobs.set(key, image)
  for (const [old, kept] of decodedBlobs) {
    if (decodedBytes <= DECODED_BYTES) break
    decodedBlobs.delete(old)
    decodedBytes -= kept.data.length
  }
  return image
}

/** Composites one frame. Layers bottom first; inside a frame a cel's `z` moves it front or back. */
export async function renderFrame(
  doc: PixelDocument, ctx: MethodContext, frameId: string, kinds: readonly LayerKind[], preserveAlpha = false,
  dither?: Set<number>, onDraw?: (layerIndex: number, image: Rgba, x: number, y: number) => void
): Promise<Rgba> {
  const drawables: Drawable[] = []
  for (const [index, layer] of doc.layers.entries()) {
    if (!layer.visible || !kinds.includes(layer.kind) || isLegacyGroundShadow(layer)) continue
    const slot = index + (layer.orderOffset ?? 0)
    if (layer.kind === 'reference') {
      if (layer.frameId !== undefined && layer.frameId !== frameId) continue
      drawables.push({ layerIndex: index, order: celDrawOrder(slot, 0), image: layer.image, x: layer.x, y: layer.y })
      continue
    }
    if (layer.kind === 'rig-part') {
      const local = dither && new Set<number>()
      const cleaned = await cleanedRig(doc, ctx, layer, frameId, preserveAlpha, local)
      if (cleaned) {
        drawables.push({ layerIndex: index, order: [slot, 0], image: cleaned, x: 0, y: 0, dither: local && [...local].map((i) => ({ x: i % doc.width, y: Math.floor(i / doc.width) })) })
        continue
      }
      const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
      const placements = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? [])
      // Inside the layer's slot: the rig order maps to [0, 1), so the layer as a whole keeps its place.
      placements.forEach((p, rank) => {
        const shape = shapes.get(p.shapeId)
        if (shape) drawables.push({ layerIndex: index, order: [slot, rank / (placements.length + 1)], image: shape.image, x: p.x, y: p.y, swap: p.swap, dither: shape.dither })
      })
      continue
    }
    const cel = layer.cels[frameId]
    if (cel) drawables.push({ layerIndex: index, order: celDrawOrder(slot, cel.z), image: cel.image, x: cel.x, y: cel.y, dither: cel.dither })
  }
  drawables.sort((a, b) => compareDrawOrder(a.order, b.order))
  const out = blankImage(doc.width, doc.height)
  const overdraw = celOverdraw(doc, frameId, drawables.map(d => doc.layers[d.layerIndex].id))
  const drawn = new Map<string, { image: Rgba; drawable: Drawable }>()
  for (const d of drawables) {
    const layer = doc.layers[d.layerIndex]
    const image = 'data' in d.image ? d.image : await blobImage(ctx, d.image)
    paste(out, image, d.x, d.y, d.swap, preserveAlpha)
    onDraw?.(d.layerIndex, image, d.x, d.y)
    if (dither) drawDither(dither, out, image, d.x, d.y, d.dither)
    if (overdraw.size && layer.kind === 'pixel') drawn.set(layer.id, { image, drawable: d })
    for (const { source, cells } of overdraw.get(layer.id) ?? []) {
      const { image: original, drawable } = drawn.get(source)!
      const marks = drawable.dither && new Set(drawable.dither.map(({ x, y }) => y * original.width + x))
      for (const to of cells) {
        const x = to % doc.width - drawable.x
        const y = Math.floor(to / doc.width) - drawable.y
        if (x < 0 || x >= original.width || y < 0 || y >= original.height) continue
        const from = y * original.width + x
        if (!original.data[from * 4 + 3]) continue
        pastePixel(out, original, from, to, undefined, preserveAlpha)
        if (marks?.has(from)) dither?.add(to)
        else dither?.delete(to)
      }
    }
  }
  return out
}

/** The body picture: what checks and the base picture use. No effects, no reference. */
export const BODY_KINDS: readonly LayerKind[] = ['pixel', 'rig-part']
export const PREVIEW_KINDS: readonly LayerKind[] = ['pixel', 'rig-part', 'fx']

/** The model guide uses the pixel layers alone, in their own layer order. */
export async function renderPixelLayers(doc: PixelDocument, ctx: MethodContext, frameId: string): Promise<Rgba> {
  const layers = doc.layers.flatMap((layer) => {
    if (layer.kind !== 'pixel') return []
    const { orderOffset: _offset, ...pixel } = layer
    return [pixel]
  })
  return renderFrame({ ...doc, layers }, ctx, frameId, ['pixel'])
}
