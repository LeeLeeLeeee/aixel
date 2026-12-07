import type { MethodContext } from '../../method'
import { blankImage, decodePng, paste, type Rgba } from '../../png'
import type { BlobRef } from '../../blobs'
import type { LayerKind, PixelDocument } from './document'

interface Drawable {
  order: [number, number]
  image: BlobRef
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

/** Composites one frame. Layers bottom first; inside a frame a cel's `z` moves it front or back. */
export async function renderFrame(doc: PixelDocument, ctx: MethodContext, frameId: string, kinds: readonly LayerKind[], preserveAlpha = false): Promise<Rgba> {
  const drawables: Drawable[] = []
  doc.layers.forEach((layer, index) => {
    if (!layer.visible || !kinds.includes(layer.kind)) return
    if (layer.kind === 'reference') {
      drawables.push({ order: celDrawOrder(index, 0), image: layer.image, x: layer.x, y: layer.y })
      return
    }
    if (layer.kind === 'rig-part') {
      const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
      for (const p of layer.frames[frameId] ?? []) {
        const shape = shapes.get(p.shapeId)
        if (shape) drawables.push({ order: [index, p.z], image: shape.image, x: p.x, y: p.y, swap: p.swap })
      }
      return
    }
    const cel = layer.cels[frameId]
    if (cel) drawables.push({ order: celDrawOrder(index, cel.z), image: cel.image, x: cel.x, y: cel.y })
  })
  drawables.sort((a, b) => compareDrawOrder(a.order, b.order))
  const out = blankImage(doc.width, doc.height)
  for (const d of drawables) paste(out, decodePng(await ctx.blobs.get(d.image)), d.x, d.y, d.swap, preserveAlpha)
  return out
}

/** The body picture: what checks and the base picture use. No effects, no reference. */
export const BODY_KINDS: readonly LayerKind[] = ['pixel', 'rig-part']
export const PREVIEW_KINDS: readonly LayerKind[] = ['pixel', 'rig-part', 'fx']
