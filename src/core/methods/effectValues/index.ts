import { join } from 'node:path'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../../shared/effects/editor'
import { newEffectLayer, TEMPLATES, type StartShape } from '../../../shared/effects/params'
import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import { assetViewpoint } from '../../../shared/mannequin'
import type { AssetPaletteSnapshot } from '../../../shared/palettes'
import { createAsset, type AssetHandle, type AssetMeta } from '../../asset'
import type { BlobStore } from '../../blobs'
import { writeJsonAtomic } from '../../fsx'
import type { Library } from '../../library'
import { readAssetPalette } from '../../palette'
import type { GameProfile } from '../../profile'
import { StageStore } from '../../stage'

export interface CreateEffectValuesInput {
  scene?: import('../../../shared/gameScene').SceneSnapshot
  viewpoint?: AssetMeta['viewpoint']
  name: string
  description?: string
  profile?: GameProfile | null
  palette?: AssetPaletteSnapshot | null
  startShape?: StartShape
  document?: Pick<EffectFile, 'layers'> & Partial<Omit<EffectFile, 'layers'>>
  variantOf?: AssetMeta['variantOf']
  plannedAs?: AssetMeta['plannedAs']
  touchReferenceBlobs?: BlobStore
}

export async function createEffectValues(lib: Library, input: CreateEffectValuesInput): Promise<AssetHandle> {
  const { profile = null, palette = null } = input
  const name = input.name.trim()
  return createAsset(lib, {
    kind: 'effect', method: EFFECT_VALUES_METHOD, name, variantOf: input.variantOf, plannedAs: input.plannedAs, viewpoint: assetViewpoint(profile, input),
    profile: profile && { gameId: profile.gameId, version: profile.version }
  }, async (staged) => {
    const description = input.description ?? input.document?.description ?? ''
    await writeJsonAtomic(join(staged.dir, 'kind-request.json'), { schemaVersion: 1, request: description, profile, palette, scene: input.scene })
    const layers = input.document?.layers ?? (input.startShape ? [newEffectLayer('layer-1', TEMPLATES[input.startShape])] : [])
    const document: EffectFile = { ...input.document, version: 2, id: `effect-${staged.meta.assetId}`, name, description, layers }
    for (const { reference } of document.touches ?? []) {
      if (!input.touchReferenceBlobs) throw new Error('손질 기준 그림을 찾을 수 없습니다.')
      await staged.blobs.put(await input.touchReferenceBlobs.get(reference), reference.ext)
    }
    await new StageStore<EffectFile>(staged, EFFECT_VALUES_STAGE).createDraft(document, 'human')
  })
}

export async function effectPalettesFor(asset: AssetHandle): Promise<EffectPalettes> {
  const palette = await readAssetPalette(asset)
  return palette ? { game: palette.colors } : {}
}
