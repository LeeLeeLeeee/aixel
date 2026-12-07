import type { MethodContext } from '../../method'
import { pixelAt, type Rgba } from '../../png'
import type { Layer, PixelDocument } from './document'
import { celDrawOrder, compareDrawOrder, renderFrame } from './render'
import type { Grid } from './tools/grid'

export function gridFromRgba(image: Rgba): Grid {
  const cells: (string | null)[] = []
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) cells.push(pixelAt(image, x, y)?.slice(0, 7) ?? null)
  }
  return { width: image.width, height: image.height, cells }
}

/** One layer's picture in one frame as a canvas-sized grid, whether or not the layer is shown. */
export async function layerGrid(doc: PixelDocument, ctx: MethodContext, layer: Layer, frameId: string): Promise<Grid> {
  const alone: PixelDocument = { ...doc, layers: [{ ...layer, visible: true }] }
  return gridFromRgba(await renderFrame(alone, ctx, frameId, [layer.kind]))
}

/** Layer ids in the order they are drawn for one frame, bottom first, by the same key as `renderFrame`. */
export function drawOrder(doc: PixelDocument, frameId: string): string[] {
  return doc.layers
    .map((layer, index) => {
      const cel = layer.kind === 'pixel' || layer.kind === 'fx' ? layer.cels[frameId] : undefined
      return { id: layer.id, order: celDrawOrder(index, cel?.z ?? 0) }
    })
    .sort((a, b) => compareDrawOrder(a.order, b.order))
    .map((d) => d.id)
}
