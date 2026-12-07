import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type ReferenceLayer } from '../methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng, pixelAt, type Rgba } from '../png'
import type { CellPoint } from '../../shared/stages'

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

export function body(asset: AssetHandle, doc: PixelDocument): Promise<Rgba> {
  return renderFrame(doc, { blobs: asset.blobs }, doc.frames[0].id, BODY_KINDS)
}

export function pngUrl(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

export async function preview(asset: AssetHandle, doc: PixelDocument): Promise<string> {
  const first = doc.layers[0]
  if (doc.layers.length === 1 && first.kind === 'reference') return pngUrl(await asset.blobs.get(first.image))
  return pngUrl(encodePng(await renderFrame(doc, { blobs: asset.blobs }, doc.frames[0].id, PREVIEW_KINDS)))
}

export function changedCells(a: Rgba, b: Rgba): CellPoint[] {
  const cells: CellPoint[] = []
  const color = (image: Rgba, x: number, y: number): string | null =>
    x < image.width && y < image.height ? pixelAt(image, x, y) : null
  for (let y = 0; y < Math.max(a.height, b.height); y++) {
    for (let x = 0; x < Math.max(a.width, b.width); x++) {
      if (color(a, x, y) !== color(b, x, y)) cells.push({ x, y })
    }
  }
  return cells
}
