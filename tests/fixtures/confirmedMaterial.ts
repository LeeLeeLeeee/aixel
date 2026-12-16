import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

export async function confirmedMaterial(root: string, name: string, slot: 'upper' | 'lower', tileSize: number, color: string): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } } })
  const image = blankImage(tileSize, tileSize)
  for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, color)
  const doc = pixelDocument(tileSize, tileSize, [color], await asset.blobs.put(encodePng(image), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stageId = '05-material'
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId, version: version.version, hash: version.documentHash } }
}
