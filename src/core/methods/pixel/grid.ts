import type { MethodContext } from '../../method'
import { pixelAt, type Rgba } from '../../png'
import { isLegacyGroundShadow, isUserReference, type Layer, type PixelDocument } from './document'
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

/** Editor draw order, bottom first. User underlays stay below artwork even when a cel has a negative z. */
export function drawOrder(doc: PixelDocument, frameId: string): string[] {
  const ordered = doc.layers
    .map((layer, index) => {
      const cel = layer.kind === 'pixel' || layer.kind === 'fx' ? layer.cels[frameId] : undefined
      return { layer, order: celDrawOrder(index + (layer.orderOffset ?? 0), cel?.z ?? 0) }
    })
    .filter(({ layer }) => !isLegacyGroundShadow(layer))
    .sort((a, b) => compareDrawOrder(a.order, b.order))
  const underlays = ordered.filter(({ layer }) => isUserReference(layer))
  const rest = ordered.filter(({ layer }) => !isUserReference(layer))
  const firstDrawing = rest.findIndex(({ layer }) => layer.kind !== 'reference')
  rest.splice(firstDrawing === -1 ? rest.length : firstDrawing, 0, ...underlays)
  return rest.map(({ layer }) => layer.id)
}
