/**
 * W82 T1: the 시험 맵 kept in the tileset's own folder (`testmap.json`). It stays in aixel: the bundle sends the tileset's
 * pieces and rules only (결정 12/16). Painting happens in the window; this side checks and saves what it sends.
 */
import { join } from 'node:path'
import { TILESET_FINISH_STAGE, type TilesetSettings } from '../../shared/tileKinds'
import {
  emptyTestMap, hasTestMap, isTestMapAreaPng, STALE_TEST_MAP_AREAS, testMapFileProblem, type TestMapAreaPng, type TestMapAreaReview, type TestMapEdge, type TestMapFile, type TestMapSide, type TestMapUnderlayMaterial, type TestMapView
} from '../../shared/tileTestMap'
import { EDGE_SHAPE_FILE, edgeFileProblem, edgeHasSidePaint, withEdgeSideDefaults, type TileEdgeFile } from '../../shared/tileEdgeShape'
import { withStageLock } from '../stageLock'
import { openAsset, type AssetHandle } from '../asset'
import { LookOnlyBlobs } from '../blobs'
import { canonicalJson } from '../hash'
import { getMethod } from '../method'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { listAssetIds, openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import { assetOutput, choiceRef, readAssetInputs, readAssetInputVersion } from '../stages/assetInputs'
import { exportStageOf, readTileRequest } from '../stages/kinds'
import { pngUrl } from '../stages/pictures'
import { framePng } from './run'

export const TEST_MAP_FILE = 'testmap.json'

/** Colours for a side described in words: the board's 모래 and 풀밭. */
export const EMPTY_TEST_MAP_SIDE: TestMapSide = { name: '빈 곳', color: '#82d9e6', picture: null, empty: true }

const WORDS_COLOURS = { upper: '#ffce73', lower: '#438575' } as const

const mapPath = (asset: AssetHandle): string => join(asset.dir, TEST_MAP_FILE)

const turns = new Map<string, Promise<unknown>>()
/**
 * Runs `work` after every earlier call for the same file has finished: reading the revision, checking it and writing
 * the file happen as one step, so two saves can never both pass the check and the later one overwrite the first.
 */
export function inTurn<T>(file: string, work: () => Promise<T>): Promise<T> {
  const before = turns.get(file) ?? Promise.resolve()
  const mine = before.then(() => withStageLock(`${file}.lock`, work))
  const settled = mine.then(() => undefined, () => undefined)
  turns.set(file, settled)
  void settled.then(() => { if (turns.get(file) === settled) turns.delete(file) })
  return mine
}

async function tilesetOf(asset: AssetHandle) {
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset') throw new Error('타일셋에만 시험 맵이 있습니다.')
  if (!hasTestMap(request.settings.tileset)) throw new Error('시험 맵은 16장(반 칸 옮김) 타일셋에서 칠합니다.')
  return request.settings.tileset
}

export async function readTestMapFile(asset: AssetHandle): Promise<TestMapFile> {
  if (!(await exists(mapPath(asset)))) return emptyTestMap()
  const value = await readJson(mapPath(asset))
  const problem = testMapFileProblem(value)
  if (problem) throw new Error(problem)
  return value as TestMapFile
}

/** The colour most of a picture's opaque pixels have. */
export function mainColour(image: Rgba): string | null {
  const counts = new Map<number, number>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] < 255) continue
    const key = (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2]
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let best: number | null = null, most = 0
  for (const [key, count] of counts) if (count > most) { best = key; most = count }
  return best === null ? null : `#${best.toString(16).padStart(6, '0')}`
}

export async function sideOf(asset: AssetHandle, side: 'upper' | 'lower', words: boolean): Promise<TestMapSide> {
  const fallback: TestMapSide = { name: side === 'upper' ? '위 재질' : '아래 재질', color: WORDS_COLOURS[side], picture: null }
  if (words) return fallback
  const choice = (await readAssetInputs(asset)).find(({ slot }) => slot === side)
  if (!choice) return fallback
  const ref = choiceRef(choice)
  const { source, version } = await readAssetInputVersion(asset.lib, ref)
  const blobs = new LookOnlyBlobs(source.blobs.dir)
  const output = await assetOutput({ ...source, blobs }, ref.stageId, version.document)
  if (output.shape !== 'picture') return { ...fallback, name: source.meta.name }
  const bytes = await blobs.get(output.picture)
  return { name: source.meta.name, color: mainColour(decodePng(bytes)) ?? fallback.color, picture: pngUrl(bytes) }
}

/** The 16 pieces of the tileset's 마무리: the draft when there is one, else the newest version. */
async function piecesOf(asset: AssetHandle): Promise<{ pieces: string[]; from: string; draftHash: string | null } | null> {
  const store = new StageStore<PixelDocument>(asset, TILESET_FINISH_STAGE)
  let doc: PixelDocument | null = null
  let from = ''
  const draft = await store.readDraft().catch(async (cause: unknown) => {
    if (await store.hasDraft()) throw cause
    return null
  })
  if (draft) {
    doc = draft.document
    from = '마무리 작업본'
  } else {
    const latest = await store.latestVersion()
    if (latest) {
      doc = latest.document
      from = `마무리 ${latest.version}판`
    }
  }
  if (doc?.finish?.kind !== 'tileset' || doc.finish.tiles.length !== 16) return null
  const finish = doc.finish
  const pieces = await Promise.all(finish.tiles.map(async (id) => pngUrl(encodePng(decodePng(await framePng(asset, doc, id))))))
  return { pieces, from, draftHash: draft ? documentHash(draft.document) : null }
}

/** W83 E1fix: the saved 경계 모양, so 맵 칠하기 draws the same map as 경계 모양; a file that cannot be read = none. */
async function edgeOf(asset: AssetHandle, tileset: TilesetSettings, palette: readonly string[]): Promise<TestMapEdge | null> {
  const { tileSize, view } = tileset
  const path = join(asset.dir, EDGE_SHAPE_FILE)
  if (!(await exists(path))) return null
  const value = await readJson(path).catch(() => null)
  if (edgeFileProblem(value, { width: tileSize, height: view === 'quarter' ? Math.ceil(tileSize / 2) : tileSize })) return null
  const { values, brush } = value as TileEdgeFile
  return { values: withEdgeSideDefaults(values, edgeHasSidePaint(tileset), palette), brush }
}

/** Null for an asset with no 시험 맵 (not a 16-piece tileset). */
export async function readTestMap(root: string, assetId: string): Promise<TestMapView | null> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset' || !hasTestMap(request.settings.tileset)) return null
  const tileset = request.settings.tileset
  const [map, upper, lower, pieces, edge] = await Promise.all([
    readTestMapFile(asset),
    sideOf(asset, 'upper', tileset.upper.source === 'words'),
    tileset.lower.source === 'empty' ? EMPTY_TEST_MAP_SIDE : sideOf(asset, 'lower', tileset.lower.source === 'words'),
    piecesOf(asset),
    edgeOf(asset, tileset, request.defaults.palette ?? [])
  ])
  return { map, tileSize: tileset.tileSize, quarter: tileset.view === 'quarter', upper, lower, pieces: pieces?.pieces ?? null, piecesFrom: pieces?.from ?? null, edge }
}

export async function readTestMapAreaReview(root: string, assetId: string): Promise<TestMapAreaReview | null> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset' || !hasTestMap(request.settings.tileset)) return null
  const { revision, savedAreas: areas = [] } = await readTestMapFile(asset)
  const current = areas.length ? await piecesOf(asset).catch(() => null) : null
  return { revision, areas, draftHash: current?.draftHash ?? null, pieces: current?.pieces ?? null }
}

/** Keep the map revision checked by the window until the finish draft is committed. */
export function withTestMapRevision<T>(asset: AssetHandle, revision: number, work: () => Promise<T>): Promise<T> {
  return inTurn(mapPath(asset), async () => {
    if ((await readTestMapFile(asset)).revision !== revision) throw new Error(STALE_TEST_MAP_AREAS)
    return work()
  })
}

export async function putTestMapAreaPng(root: string, assetId: string, url: string): Promise<TestMapAreaPng> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await tilesetOf(asset)
  const prefix = 'data:image/png;base64,'
  if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 32_000_000) throw new Error('자리 그림을 저장할 수 없습니다.')
  const ref = await asset.blobs.put(Buffer.from(url.slice(prefix.length), 'base64'), 'png')
  return { hash: ref.hash, ext: 'png' }
}

export async function readTestMapAreaPngs(root: string, assetId: string, refs: TestMapAreaPng[]): Promise<Record<string, string | null>> {
  const asset = await openAsset(await openLibrary(root), assetId)
  if (!Array.isArray(refs) || !refs.every(isTestMapAreaPng)) throw new Error('자리 그림을 읽을 수 없습니다.')
  return Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref.hash, await asset.blobs.get(ref).then(pngUrl, () => null)])))
}

/** Saves `next` when the file on disk is still at `next.revision`; the saved file is one revision on. */
export async function saveTestMap(root: string, assetId: string, next: TestMapFile, base: TestMapFile): Promise<TestMapFile> {
  const asset = await openAsset(await openLibrary(root), assetId)
  await tilesetOf(asset)
  const problem = testMapFileProblem(next)
  if (problem) throw new Error(problem)
  return inTurn(mapPath(asset), async () => {
    const current = await readTestMapFile(asset)
    if (current.revision !== next.revision || !base || canonicalJson(current) !== canonicalJson(base)) throw new Error('시험 맵이 다른 곳에서 바뀌었습니다. 다시 열어 주세요.')
    const saved: TestMapFile = { ...next, revision: next.revision + 1 }
    await writeJsonAtomic(mapPath(asset), saved)
    return saved
  })
}

/**
 * W84: the library's confirmed materials whose first tile is the tileset's tile size, for 빈 곳 바탕 in 맵 칠하기 and
 * 경계 모양. Only read to look: the tile is drawn in memory and nothing in the library is written, so a read-only library
 * lists them too. A material that cannot be read is left out.
 */
export async function testMapUnderlays(root: string, assetId: string): Promise<TestMapUnderlayMaterial[]> {
  const lib = await openLibrary(root)
  const request = await readTileRequest(await openAsset(lib, assetId))
  if (request?.settings.kind !== 'tileset') return []
  const size = request.settings.tileset.tileSize
  const rows = await Promise.all((await listAssetIds(lib)).filter((id) => id !== assetId).map(async (id) => {
    try {
      const asset = await openAsset(lib, id)
      if (asset.meta.kind !== 'material') return null
      const stageId = await exportStageOf(asset)
      const blobs = new LookOnlyBlobs(asset.blobs.dir)
      const version = await new StageStore(asset, stageId).latestVersion()
      if (!version) return null
      const output = await getMethod(asset.meta.method).output?.(version.document, { blobs, stage: { asset, id: stageId } })
      if (output?.shape !== 'picture' || output.width !== size || output.height !== size) return null
      return { assetId: id, name: asset.meta.name, version: version.version, picture: pngUrl(await blobs.get(output.picture)) }
    } catch {
      return null
    }
  }))
  return rows.filter((row) => row !== null).sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}
