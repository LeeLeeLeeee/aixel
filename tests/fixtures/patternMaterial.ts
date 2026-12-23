import type { AssetHandle } from '../../src/core/asset'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { TilesetSettings } from '../../src/shared/tileKinds'

/** A confirmed material whose first tile is a small two-colour pattern. */
export async function patternMaterial(root: string, name: string, colors: string[], tileSize = 16, view: TilesetSettings['view'] = 'top-down') {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize, view, repeat: 'both', variants: 1 } } })
  await publishPattern(asset, colors, tileSize)
  return asset
}

export async function publishPattern(asset: AssetHandle, colors: string[], tileSize = 16) {
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(tileSize, tileSize)
  for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
  const document = pixelDocument(tileSize, tileSize, colors, await asset.blobs.put(encodePng(image), 'png'))
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

/** The newest confirmed 05 of a material, as a tileset's input `slot` holds it. */
export async function pinMaterial(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}
