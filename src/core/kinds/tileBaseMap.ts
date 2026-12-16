/**
 * W82 T3: 바탕과 장식 kept in the material's own folder (`basemap.json`). The four base tiles are the material's own
 * variants (its 마무리 frames: 변형 1 = 메인); this file adds the ratio, the seed, the pinned cells and the decoration
 * layer. Decoration pictures are blobs of the material. Nothing here goes into the bundle yet (보내기 says so).
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BASE_DEFAULT_WEIGHTS, baseMapFileProblem, emptyBaseMap, type BaseMapFile, type BaseMapView
} from '../../shared/tileBaseMap'
import { MATERIAL_FINISH_STAGE } from '../../shared/tileKinds'
import { openAsset, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng } from '../png'
import { StageStore } from '../stage'
import { readTileRequest } from '../stages/kinds'
import { pngUrl } from '../stages/pictures'
import { framePng } from './run'
import { inTurn } from './tileTestMap'

export const BASE_MAP_FILE = 'basemap.json'
/** A decoration picture: at most one tile of 64 px on a side times four (a 2×2 stone at 32 px). */
const DECO_MAX_SIDE = 256

const mapPath = (asset: AssetHandle): string => join(asset.dir, BASE_MAP_FILE)

async function materialOf(asset: AssetHandle) {
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'material') throw new Error('재질에만 바탕 시험 맵이 있습니다.')
  return request.settings.material
}

/** The material's variants: the 마무리 draft when there is one, else its newest version, else none yet. */
async function variantsOf(asset: AssetHandle): Promise<{ variants: string[]; ids: string[]; from: string | null }> {
  const store = new StageStore<PixelDocument>(asset, MATERIAL_FINISH_STAGE)
  let doc: PixelDocument | null = null
  let from: string | null = null
  if (await store.hasDraft()) {
    doc = (await store.readDraft()).document
    from = '마무리 작업본'
  } else {
    const latest = await store.latestVersion()
    if (latest) {
      doc = latest.document
      from = `마무리 ${latest.version}판`
    }
  }
  if (!doc || !doc.frames.length) return { variants: [], ids: [], from: null }
  const frames = doc.frames.slice(0, 4)
  const variants = await Promise.all(frames.map(async ({ id }) => pngUrl(encodePng(decodePng(await framePng(asset, doc, id))))))
  return { variants, ids: frames.map(({ id }) => id), from }
}

/**
 * The saved file fitted to the material's variant count now: a material that gained or lost variants since gets the
 * default ratio for the new count, and pins to a variant that is gone are dropped. Nothing else moves.
 */
export function fitBaseMap(file: BaseMapFile, variants: number): BaseMapFile {
  const count = Math.max(1, variants)
  if (file.weights.length === count) return file
  const fit = (state: Pick<BaseMapFile, 'weights' | 'pins'>) => ({
    weights: [...(BASE_DEFAULT_WEIGHTS[count] ?? [100])],
    pins: Object.fromEntries(Object.entries(state.pins).filter(([, v]) => v < count))
  })
  return { ...file, ...fit(file), undo: [], redo: [], confirmed: null }
}

async function readBaseMapFile(asset: AssetHandle, variants: number): Promise<BaseMapFile> {
  if (!(await exists(mapPath(asset)))) return emptyBaseMap(variants)
  const value = await readJson(mapPath(asset)) as BaseMapFile
  // Read against the count it was saved with, then fit it to the variants the material has now.
  const problem = baseMapFileProblem(value, Array.isArray(value?.weights) ? value.weights.length : 0)
  if (problem) throw new Error(problem)
  return fitBaseMap(value, variants)
}

async function decoPicturesOf(asset: AssetHandle, file: BaseMapFile): Promise<Record<string, string>> {
  const all = [file, ...file.undo, ...file.redo].flatMap(({ decos }) => decos)
  const out: Record<string, string> = {}
  for (const deco of all) {
    if (out[deco.id] || !(await asset.blobs.has(deco.picture))) continue
    out[deco.id] = pngUrl(await asset.blobs.get(deco.picture))
  }
  return out
}

/** Null for an asset that is not a material. */
export async function readBaseMap(root: string, assetId: string): Promise<BaseMapView | null> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'material') return null
  const { variants, ids, from } = await variantsOf(asset)
  const map = await readBaseMapFile(asset, variants.length || 1)
  return { map, tileSize: request.settings.material.tileSize, variants, variantIds: ids, variantsFrom: from, decoPictures: await decoPicturesOf(asset, map) }
}

/** Saves `next` when the file on disk is still at `next.revision`; the saved file is one revision on. */
export async function saveBaseMap(root: string, assetId: string, next: BaseMapFile): Promise<BaseMapFile> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await materialOf(asset)
  const { variants } = await variantsOf(asset)
  const problem = baseMapFileProblem(next, variants.length || 1)
  if (problem) throw new Error(problem)
  for (const deco of next.decos) if (!(await asset.blobs.has(deco.picture))) throw new Error(`장식 그림이 없습니다. ${deco.name}`)
  return inTurn(mapPath(asset), async () => {
    const current = await readBaseMapFile(asset, variants.length || 1)
    if (current.revision !== next.revision) throw new Error('바탕 시험 맵이 다른 곳에서 바뀌었습니다. 다시 열어 주세요.')
    const saved: BaseMapFile = { ...next, revision: next.revision + 1 }
    await writeJsonAtomic(mapPath(asset), saved)
    return saved
  })
}

/** Keeps a PNG as a decoration picture of the material; the map refers to it once it is saved with a decoration. */
export async function importBaseDeco(root: string, assetId: string, file: string): Promise<{ picture: { hash: string; ext: 'png' }; url: string }> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await materialOf(asset)
  const bytes = await readFile(file)
  const image = decodePng(bytes)
  if (image.width > DECO_MAX_SIDE || image.height > DECO_MAX_SIDE) throw new Error(`장식 그림은 ${DECO_MAX_SIDE} px 안이어야 합니다.`)
  const clean = encodePng(image)
  const picture = await asset.blobs.put(clean, 'png')
  return { picture: { hash: picture.hash, ext: 'png' }, url: pngUrl(clean) }
}
