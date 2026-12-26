/**
 * M33c: the few things the skill effect set needs from effect assets, in one place (M33a owns the value method).
 * - which effects there are and their confirmed versions (값 이펙트: `values` 단계, 프레임 이펙트: 보내는 단계)
 * - one version as the set's preview data
 * - a new value effect saved as version 1 (templates, 색 변형, [새로])
 */
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import { assetViewpoint } from '../shared/mannequin'
import type { EffectFile } from '../shared/effects/types'
import type { SetEffectData } from '../shared/effectSets'
import { assetPaths, createAsset, openAsset, type AssetHandle, type AssetMeta } from './asset'
import { exists, readJson } from './fsx'
import type { GameProfile } from './profile'
import { listAssetIds, readProfile, type Library } from './library'
import { createEffectValues, effectPalettesFor } from './methods/effectValues'
import { editPaletteColor } from './methods/pixel/docChanges'
import type { PixelDocument } from './methods/pixel/document'
import { readAssetPalette } from './palette'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { layerBlobs } from './kinds/layeredStages'
import { encodePng } from './png'
import { documentHash, StageStore } from './stage'
import { pngUrl } from './stages/pictures'
import { exportStageOf, readKindRequest } from './stages/kinds'

/** `layers`: a pixel effect made with layers (M38, `kind-request.json` has `layered`). */
export type EffectMethod = 'values' | 'frames' | 'layers'

/** The method the asset meta tells: a pixel effect counts as `frames` until `effectMethodFor` reads its request. */
export function effectMethodOf(meta: Pick<AssetMeta, 'kind' | 'method'>): EffectMethod | null {
  if (meta.kind !== 'effect') return null
  if (meta.method === EFFECT_VALUES_METHOD) return 'values'
  return meta.method === 'pixel' ? 'frames' : null
}

/** The effect's method with layered pixel effects told apart (m38-effect-layers.md 5-3). */
export async function effectMethodFor(asset: AssetHandle): Promise<EffectMethod | null> {
  const method = effectMethodOf(asset.meta)
  if (method !== 'frames') return method
  return (await readKindRequest(asset))?.layered ? 'layers' : 'frames'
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

/** One version as the set screen plays it: values as they are, frames as PNG cuts, layers as their document and pictures. */
export async function readEffectData(asset: AssetHandle, version: number): Promise<SetEffectData> {
  const method = await effectMethodFor(asset)
  if (method === 'values') {
    const palettes = await effectPalettesFor(asset)
    return { kind: 'values', file: await readValueVersion(asset, version), palettes: palettes.game ? { game: [...palettes.game] } : {} }
  }
  if (method === 'layers') {
    const doc = (await new StageStore<PixelDocument>(asset, await versionStage(asset)).readVersion(version)).document
    const layered = doc.layered
    if (!layered?.anchor) throw new Error('확정 판에 레이어 이펙트 문서가 없습니다.')
    const images: Record<string, string> = {}
    for (const blob of layerBlobs(layered)) images[blob.hash] ??= pngUrl(await asset.blobs.get(blob))
    return { kind: 'layers', doc: layered, images, anchor: layered.anchor, palettes: { game: [...doc.palette] } }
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
    kind: 'frames', width: doc.width, height: doc.height, frames, colors: doc.palette.map((c) => c.toLowerCase()),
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
      const method = await effectMethodFor(asset)
      if (!method) continue
      const latestVersion = await latestEffectVersion(asset)
      if (latestVersion !== null) out.push({ asset, method, latestVersion })
    } catch {
      /* a broken asset is shown by the library list, not here */
    }
  }
  return out
}

export async function effectSourceViewpoint(source: AssetHandle) {
  if (source.meta.viewpoint) return source.meta.viewpoint
  const request = await readKindRequest(source)
  if (request) return assetViewpoint({ view: request.defaults.view, camera: request.defaults.camera ?? request.profile?.camera })
  const path = join(source.dir, 'kind-request.json')
  if (effectMethodOf(source.meta) === 'values' && await exists(path)) {
    const { profile } = await readJson(path) as { profile?: GameProfile | null }
    return assetViewpoint(profile)
  }
  const profile = source.meta.profile ? await readProfile(source.lib, source.meta.profile.gameId).catch(() => null) : null
  return assetViewpoint(profile)
}

/** A new value effect from `document`'s layers, confirmed as version 1 so a set can pin it. A failed confirm leaves no asset. */
export async function createValueEffectV1(lib: Library, input: {
  name: string
  document: EffectFile
  gameId?: string | null
  /** 색 변형: the original's value effect, whose game palette copy goes along (its slots stay as they are). */
  variantOf?: { asset: AssetHandle; version: number }
}): Promise<{ assetId: string; version: number }> {
  const gameId = input.gameId ?? input.variantOf?.asset.meta.profile?.gameId ?? null
  const profile = gameId ? await readProfile(lib, gameId).catch(() => null) : null
  const palette = input.variantOf ? await readAssetPalette(input.variantOf.asset) : null
  const asset = await createEffectValues(lib, {
    name: input.name, description: input.document.description, document: input.document, profile, palette,
    ...(input.variantOf ? {
      viewpoint: await effectSourceViewpoint(input.variantOf.asset),
      variantOf: { assetId: input.variantOf.asset.meta.assetId, version: input.variantOf.version },
      touchReferenceBlobs: input.variantOf.asset.blobs
    } : {})
  })
  try {
    const version = await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).commitVersion('human')
    return { assetId: asset.meta.assetId, version: version.version }
  } catch (error) {
    await removeEffectAsset(asset)
    throw error
  }
}

/**
 * 그림 이펙트의 색 변형: one confirmed version of a frame effect, its palette colours swapped by `map` (each cell of a
 * colour follows it, as the palette editor does), confirmed as version 1 of a new effect with 「원본」. The new effect
 * has only that confirmed picture; the original's earlier stages and versions stay with the original.
 */
export async function createFrameEffectV1(lib: Library, input: {
  name: string
  source: AssetHandle
  version: number
  map: Readonly<Record<string, string>>
}): Promise<{ assetId: string; version: number }> {
  const { source } = input
  const stage = await exportStageOf(source)
  const doc = (await new StageStore<PixelDocument>(source, stage).readVersion(input.version)).document
  let version = 0
  const asset = await createAsset(lib, {
    kind: 'effect', method: source.meta.method, name: input.name, profile: source.meta.profile,
    viewpoint: await effectSourceViewpoint(source),
    variantOf: { assetId: source.meta.assetId, version: input.version }
  }, async (staged) => {
    // The request file gives the new asset the same stages; the blobs hold the cut pictures the document points at.
    await cp(join(source.dir, 'kind-request.json'), join(staged.dir, 'kind-request.json'))
    await cp(assetPaths.blobs(source.dir), assetPaths.blobs(staged.dir), { recursive: true })
    const store = new StageStore<PixelDocument>(staged, stage)
    await store.createDraft(doc, 'human')
    await recolorFrames(store, input.map)
    version = (await store.commitVersion('human')).version
  })
  return { assetId: asset.meta.assetId, version }
}

/**
 * Swaps the draft's palette colours one by one with `editPaletteColor`. Every colour goes through a spare colour first,
 * so a swap whose new colour is another one's old colour (빨강→파랑, 파랑→빨강) does not mix the two up. A new colour
 * that another palette colour already has is left out: the two would become one and could not be told apart again.
 */
async function recolorFrames(store: StageStore<PixelDocument>, map: Readonly<Record<string, string>>): Promise<void> {
  const palette = (await store.readDraft()).document.palette
  const moving = palette.filter((c) => (map[c.toLowerCase()] ?? c.toLowerCase()) !== c.toLowerCase())
  const taken = new Set(palette.filter((c) => !moving.includes(c)).map((c) => c.toLowerCase()))
  const moves: [string, string][] = []
  for (const from of moving) {
    const to = map[from.toLowerCase()]
    if (taken.has(to)) continue
    taken.add(to)
    moves.push([from, to])
  }
  const used = new Set([...palette.map((c) => c.toLowerCase()), ...taken])
  let next = 1
  const spare = (): string => {
    while (used.has(`#${next.toString(16).padStart(6, '0')}`)) next++
    const color = `#${next.toString(16).padStart(6, '0')}`
    used.add(color)
    return color
  }
  const steps = moves.map(([from, to]) => ({ from, via: spare(), to }))
  const ctx = { blobs: store.asset.blobs, stage: { asset: store.asset, id: store.stageId } }
  for (const [from, to] of [...steps.map((s) => [s.from, s.via]), ...steps.map((s) => [s.via, s.to])]) {
    const draft = (await store.readDraft()).document
    const changes = await editPaletteColor(draft, ctx, from, to)
    if (changes.length) await store.applyEdit({ author: 'human', reason: '색 변형', baseHash: documentHash(draft), changes })
  }
}

/** Takes away an effect made by a variant that did not finish. */
export async function removeEffectAsset(asset: AssetHandle): Promise<void> {
  await rm(asset.dir, { recursive: true, force: true })
}
