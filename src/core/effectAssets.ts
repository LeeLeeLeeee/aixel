/**
 * M33c: the few things the skill effect set needs from effect assets, in one place (M33a owns the value method).
 * - which effects there are and their confirmed versions (값 이펙트: `values` 단계, 프레임 이펙트: 보내는 단계)
 * - one version as the set's preview data
 * - a new value effect saved as version 1 (templates, 색 변형, [새로])
 */
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import type { EffectFile } from '../shared/effects/types'
import type { SetEffectData } from '../shared/effectSets'
import { openAsset, type AssetHandle, type AssetMeta } from './asset'
import { listAssetIds, readProfile, type Library } from './library'
import { createEffectValues, effectPalettesFor } from './methods/effectValues'
import type { PixelDocument } from './methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { encodePng } from './png'
import { StageStore } from './stage'
import { exportStageOf } from './stages/kinds'

export type EffectMethod = 'values' | 'frames'

export function effectMethodOf(meta: Pick<AssetMeta, 'kind' | 'method'>): EffectMethod | null {
  if (meta.kind !== 'effect') return null
  if (meta.method === EFFECT_VALUES_METHOD) return 'values'
  return meta.method === 'pixel' ? 'frames' : null
}

async function versionStage(asset: AssetHandle): Promise<string> {
  return effectMethodOf(asset.meta) === 'values' ? EFFECT_VALUES_STAGE : exportStageOf(asset)
}

/** The effect's confirmed versions, oldest first. */
export async function effectVersions(asset: AssetHandle): Promise<number[]> {
  return new StageStore(asset, await versionStage(asset)).listVersions()
}

export async function latestEffectVersion(asset: AssetHandle): Promise<number | null> {
  return (await effectVersions(asset)).at(-1) ?? null
}

/** The value document of one confirmed version. */
export async function readValueVersion(asset: AssetHandle, version: number): Promise<EffectFile> {
  return (await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readVersion(version)).document
}

/** The value effect's working copy. */
export async function readValueDraft(asset: AssetHandle): Promise<EffectFile> {
  return (await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readDraft()).document
}

/** One version as the set screen plays it: values as they are, frames as PNG cuts. */
export async function readEffectData(asset: AssetHandle, version: number): Promise<SetEffectData> {
  const method = effectMethodOf(asset.meta)
  if (method === 'values') {
    const palettes = await effectPalettesFor(asset)
    return { kind: 'values', file: await readValueVersion(asset, version), palettes: palettes.game ? { game: [...palettes.game] } : {} }
  }
  if (method !== 'frames') throw new Error('이펙트 에셋이 아닙니다.')
  const stage = await versionStage(asset)
  const doc = (await new StageStore<PixelDocument>(asset, stage).readVersion(version)).document
  const ctx = { blobs: asset.blobs, stage: { asset, id: stage } }
  const frames: { image: string; durationMs: number }[] = []
  for (const frame of doc.frames) {
    const png = encodePng(await renderFrame(doc, ctx, frame.id, PREVIEW_KINDS))
    frames.push({ image: `data:image/png;base64,${png.toString('base64')}`, durationMs: frame.durationMs })
  }
  const finish = doc.finish && doc.finish.kind === 'effect' ? doc.finish : null
  return {
    kind: 'frames', width: doc.width, height: doc.height, frames,
    anchor: finish?.anchor ?? { x: Math.floor(doc.width / 2), y: Math.floor(doc.height / 2) },
    loop: finish?.loop ?? false
  }
}

/** Effect assets with at least one confirmed version. Unreadable assets are left out. */
export async function listEffectAssets(lib: Library): Promise<{ asset: AssetHandle; method: EffectMethod; latestVersion: number }[]> {
  const out: { asset: AssetHandle; method: EffectMethod; latestVersion: number }[] = []
  for (const id of await listAssetIds(lib)) {
    try {
      const asset = await openAsset(lib, id)
      const method = effectMethodOf(asset.meta)
      if (!method) continue
      const latestVersion = await latestEffectVersion(asset)
      if (latestVersion !== null) out.push({ asset, method, latestVersion })
    } catch {
      /* a broken asset is shown by the library list, not here */
    }
  }
  return out
}

/** A new value effect from `document`'s layers, confirmed as version 1 so a set can pin it. */
export async function createValueEffectV1(lib: Library, input: {
  name: string
  document: EffectFile
  gameId?: string | null
  variantOf?: { assetId: string; version: number }
}): Promise<{ assetId: string; version: number }> {
  const profile = input.gameId ? await readProfile(lib, input.gameId).catch(() => null) : null
  const asset = await createEffectValues(lib, {
    name: input.name, description: input.document.description, document: input.document, profile,
    ...(input.variantOf ? { variantOf: input.variantOf } : {})
  })
  const version = await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).commitVersion('human')
  return { assetId: asset.meta.assetId, version: version.version }
}
