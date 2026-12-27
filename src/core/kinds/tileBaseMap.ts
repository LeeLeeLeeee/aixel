import { roomRepeats, type RoomCell } from './roomRepeats'
import { TILE_PACK_BASES } from '../../shared/tilePack'
import { tilePackRoom } from './tilePack'
import { quarterPartName, quarterRoom, quarterParts } from './quarterTiles'
/**
 * W82 T3: 바탕과 장식 kept in the material's own folder (`basemap.json`). The base tiles are the material's own
 * variants (its 마무리 frames: 변형 1 = 메인); this file adds the ratio, the seed, the pinned cells and the decoration
 * layer. Tileset finishing copies confirmed terrain rules and their image blobs.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BASE_VARIANT_LIMIT, baseFitted, baseMapFileProblem, emptyBaseMap, type BaseMapFile, type BaseMapView
} from '../../shared/tileBaseMap'
import { MATERIAL_FINISH_STAGE } from '../../shared/tileKinds'
import { canonicalJson } from '../hash'
import { openAsset, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng, type Rgba } from '../png'
import { StageStore } from '../stage'
import { readTileDrawingRequest, readTileRequest } from '../stages/kinds'
import { pngUrl } from '../stages/pictures'
import { stageArtifactsOf } from '../stages/state'
import { framePng } from './run'
import { terrainPaletteProblem } from './terrainDetail'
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
async function baseMaterial(asset: AssetHandle): Promise<{ doc: PixelDocument | null; from: string | null }> {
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
  return { doc, from }
}

const paletteOf = (doc: PixelDocument | null) => new Set(doc?.palette.map(color => color.toLowerCase()))

function baseCount(doc: PixelDocument | null): number {
  if (!doc?.frames.length) return 1
  const limit = doc.finish?.kind === 'tileset' || (doc.finish?.kind === 'material' && doc.finish.terrainPack)
    ? TILE_PACK_BASES.length : BASE_VARIANT_LIMIT
  return Math.min(doc.frames.length, limit)
}

async function variantsOf(asset: AssetHandle) {
  const { doc, from } = await baseMaterial(asset)
  if (!doc || !doc.frames.length) return { variants: [], ids: [], from: null, palette: paletteOf(doc) }
  const frames = doc.frames.slice(0, baseCount(doc))
  const variants = await Promise.all(frames.map(async ({ id }) => pngUrl(encodePng(decodePng(await framePng(asset, doc, id))))))
  return { variants, ids: frames.map(({ id }) => id), from, palette: paletteOf(doc), doc }
}

/**
 * The saved file fitted to the material's variant count now: the ratio kept for that count (else the default). Pins to a
 * variant that is gone stay, drawn by the ratio until it is back; decorations and history stay. A confirmed map whose
 * variants changed is not confirmed any more.
 */
export function fitBaseMap(file: BaseMapFile, variants: number): BaseMapFile {
  const count = Math.max(1, Math.min(BASE_VARIANT_LIMIT, variants))
  if (file.weights.length === count) return file
  return { ...baseFitted(file, count), confirmed: null }
}

export async function readBaseMapFile(asset: AssetHandle, variants?: number): Promise<BaseMapFile> {
  if (!(await exists(mapPath(asset)))) return emptyBaseMap(variants ?? 1)
  const value = await readJson(mapPath(asset)) as BaseMapFile
  // Read against the count it was saved with, then fit it to the variants the material has now.
  const problem = baseMapFileProblem(value, Array.isArray(value?.weights) ? value.weights.length : 0)
  if (problem) throw new Error(problem)
  return variants === undefined ? value : fitBaseMap(value, variants)
}

async function decoPicturesOf(asset: AssetHandle, file: BaseMapFile, palette: ReadonlySet<string>) {
  const all = [file, ...file.undo, ...file.redo].flatMap(({ decos }) => decos)
  const decoPictures: Record<string, string> = {}, decoPaletteProblems: Record<string, string> = {}
  for (const deco of all) {
    if (decoPictures[deco.id] || !(await asset.blobs.has(deco.picture))) continue
    const bytes = await asset.blobs.get(deco.picture)
    decoPictures[deco.id] = pngUrl(bytes)
    const problem = palette.size ? terrainPaletteProblem(decodePng(bytes), palette) : null
    if (problem) decoPaletteProblems[deco.picture.hash] = problem
  }
  return { decoPictures, decoPaletteProblems }
}

/** Read a material map or the native tileset’s AI tile preview. */
export async function readBaseMap(root: string, assetId: string): Promise<BaseMapView | null> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await readTileDrawingRequest(asset)
  if (request?.settings.kind !== 'material') return null
  const { variants, ids, from, palette, doc } = await variantsOf(asset)
  const details = doc?.finish?.kind === 'material' ? doc.finish.terrainPack : undefined
  const cells: RoomCell[] = []
  const preview = (room: Rgba, cellWidth: number, cellHeight: number) => ({
    room: pngUrl(encodePng(room)), width: room.width, height: room.height, cellWidth, cellHeight,
    repeats: roomRepeats(room, cells, cellWidth, cellHeight)
  })
  let tilePack: BaseMapView['tilePack']
  if (doc?.finish?.kind === 'tileset') {
    const native = (await readTileRequest(asset))?.settings
    if (native?.kind === 'tileset' && native.tileset.view === 'quarter') {
      const parts = await Promise.all(quarterParts(native.tileset).map(async id => ({
        id, name: quarterPartName(id), bytes: await framePng(asset, doc, id)
      })))
      const images = new Map(parts.map(({ id, bytes }) => [id, decodePng(bytes)]))
      const { checks = [] } = await stageArtifactsOf(asset, MATERIAL_FINISH_STAGE, doc) ?? {}
      tilePack = { ...preview(quarterRoom(native.tileset, images, cells), doc.width, doc.height),
        pictures: parts.map(({ id, name, bytes }) => ({ id, name, url: pngUrl(bytes) })),
        notices: checks.filter(({ id }) => id.startsWith('tile-pack-')).map(({ text }) => text) }
    }
  } else if (details && doc) {
    const pictures = [
      ...TILE_PACK_BASES.flatMap(({ id, name }, index) => variants[index] ? [{ id, name, url: variants[index] }] : []),
      ...await Promise.all(details.pictures.map(async ({ id, name, picture }) => ({ id, name, url: pngUrl(await asset.blobs.get(picture)) })))
    ]
    const images = new Map(pictures.map(({ id, url }) => [id, decodePng(Buffer.from(url.split(',')[1], 'base64'))]))
    const { checks = [] } = await stageArtifactsOf(asset, MATERIAL_FINISH_STAGE, doc) ?? {}
    tilePack = { ...preview(tilePackRoom(doc.width, images, cells), doc.width, doc.height), pictures,
      notices: checks.filter(({ id }) => id.startsWith('tile-pack-')).map(({ text }) => text) }
  }
  const map = await readBaseMapFile(asset, variants.length || 1)
  return { map, tileSize: request.settings.material.tileSize, variants, variantIds: ids, variantsFrom: from, ...(tilePack && { tilePack }), ...await decoPicturesOf(asset, map, palette) }
}

/** Saves `next` when the file on disk is still at `next.revision`; the saved file is one revision on. */
export async function saveBaseMap(root: string, assetId: string, next: BaseMapFile, base: BaseMapFile): Promise<BaseMapFile> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await materialOf(asset)
  const { doc } = await baseMaterial(asset)
  const count = baseCount(doc)
  const problem = baseMapFileProblem(next, count)
  if (problem) throw new Error(problem)
  for (const deco of next.decos) if (!(await asset.blobs.has(deco.picture))) throw new Error(`장식 그림이 없습니다. ${deco.name}`)
  return inTurn(mapPath(asset), async () => {
    const current = await readBaseMapFile(asset, count)
    if (current.revision !== next.revision || !base || canonicalJson(current) !== canonicalJson(base)) throw new Error('바탕 시험 맵이 다른 곳에서 바뀌었습니다. 다시 열어 주세요.')
    if (next.confirmed && canonicalJson(next.confirmed) !== canonicalJson(current.confirmed)) {
      const palette = paletteOf(doc)
      for (const deco of next.decos) {
        if (!deco.terrain) continue
        const problem = terrainPaletteProblem(decodePng(await asset.blobs.get(deco.picture)), palette)
        if (problem) throw new Error(`${deco.name} · ${problem}`)
      }
    }
    const saved: BaseMapFile = { ...next, revision: next.revision + 1 }
    await writeJsonAtomic(mapPath(asset), saved)
    return saved
  })
}

/** Keeps a PNG as a decoration picture of the material; the map refers to it once it is saved with a decoration. */
export async function importBaseDeco(root: string, assetId: string, file: string): Promise<{ picture: { hash: string; ext: 'png' }; url: string; paletteProblem: string | null }> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await materialOf(asset)
  const bytes = await readFile(file)
  const image = decodePng(bytes)
  if (image.width > DECO_MAX_SIDE || image.height > DECO_MAX_SIDE) throw new Error(`장식 그림은 ${DECO_MAX_SIDE} px 안이어야 합니다.`)
  const clean = encodePng(image)
  const picture = await asset.blobs.put(clean, 'png')
  const { doc } = await baseMaterial(asset)
  const palette = paletteOf(doc)
  return { picture: { hash: picture.hash, ext: 'png' }, url: pngUrl(clean),
    paletteProblem: palette.size ? terrainPaletteProblem(image, palette) : null }
}
