import type { MethodContext } from '../../method'
import { hashJson } from '../../hash'
import { blankImage, decodePng, paste, pixelAt, setPixel, type Rgba } from '../../png'
import type { BlobRef } from '../../blobs'
import type { LayerKind, PixelDocument, RigPartLayer } from './document'

interface Drawable {
  order: [number, number]
  image: BlobRef | Rgba
  x: number
  y: number
  swap?: Record<string, string>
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
  doc: PixelDocument, ctx: MethodContext, layer: RigPartLayer, frameId: string, preserveAlpha: boolean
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
    cells.forEach(({ x, y }, i) => {
      const dx = x - p.x, dy = y - p.y
      if (dx < 0 || dy < 0 || dx >= image.width || dy >= image.height || pixelAt(image, dx, dy) === null) return
      if (effect) covered.add(i)
      else covered.delete(i)
    })
  }
  cells.forEach(({ x, y, before, after }, i) => {
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height || covered.has(i) || pixelAt(body, x, y) !== before) return
    if (after === null) {
      const at = (y * doc.width + x) * 4
      flat.data.set(fx.data.subarray(at, at + 4), at)
    } else setPixel(flat, x, y, after)
  })
  return flat
}

/** Composites one frame. Layers bottom first; inside a frame a cel's `z` moves it front or back. */
export async function renderFrame(doc: PixelDocument, ctx: MethodContext, frameId: string, kinds: readonly LayerKind[], preserveAlpha = false): Promise<Rgba> {
  const drawables: Drawable[] = []
  for (const [index, layer] of doc.layers.entries()) {
    if (!layer.visible || !kinds.includes(layer.kind)) continue
    if (layer.kind === 'reference') {
      drawables.push({ order: celDrawOrder(index, 0), image: layer.image, x: layer.x, y: layer.y })
      continue
    }
    if (layer.kind === 'rig-part') {
      const cleaned = await cleanedRig(doc, ctx, layer, frameId, preserveAlpha)
      if (cleaned) {
        drawables.push({ order: [index, 0], image: cleaned, x: 0, y: 0 })
        continue
      }
      const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
      const placements = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? [])
      // Inside the layer's slot: the rig order maps to [0, 1), so the layer as a whole keeps its place.
      placements.forEach((p, rank) => {
        const shape = shapes.get(p.shapeId)
        if (shape) drawables.push({ order: [index, rank / (placements.length + 1)], image: shape.image, x: p.x, y: p.y, swap: p.swap })
      })
      continue
    }
    const cel = layer.cels[frameId]
    if (cel) drawables.push({ order: celDrawOrder(index, cel.z), image: cel.image, x: cel.x, y: cel.y })
  }
  drawables.sort((a, b) => compareDrawOrder(a.order, b.order))
  const out = blankImage(doc.width, doc.height)
  for (const d of drawables) paste(out, 'data' in d.image ? d.image : decodePng(await ctx.blobs.get(d.image)), d.x, d.y, d.swap, preserveAlpha)
  return out
}

/** The body picture: what checks and the base picture use. No effects, no reference. */
export const BODY_KINDS: readonly LayerKind[] = ['pixel', 'rig-part']
export const PREVIEW_KINDS: readonly LayerKind[] = ['pixel', 'rig-part', 'fx']
