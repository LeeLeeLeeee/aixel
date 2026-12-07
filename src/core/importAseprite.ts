import { readFile } from 'node:fs/promises'
import { createAsset, type AssetKind } from './asset'
import type { Library } from './library'
import { PIXEL_EXPORT_STAGE } from './methods/pixel'
import { parseAseprite } from './methods/pixel/aseprite'
import type { PixelDocument } from './methods/pixel/document'
import { StageStore } from './stage'

export async function importAseprite(
  lib: Library,
  sourcePath: string,
  opts: { name: string; kind?: AssetKind }
): Promise<{ assetId: string; frames: number; layers: number }> {
  const { document, images } = parseAseprite(await readFile(sourcePath))
  const asset = await createAsset(lib, { kind: opts.kind ?? 'character', method: 'pixel', name: opts.name }, async (staged) => {
    for (const bytes of images.values()) await staged.blobs.put(bytes, 'png')
    await new StageStore<PixelDocument>(staged, PIXEL_EXPORT_STAGE).createDraft(document, 'tool:import-aseprite')
  })
  return { assetId: asset.meta.assetId, frames: document.frames.length, layers: document.layers.length }
}
