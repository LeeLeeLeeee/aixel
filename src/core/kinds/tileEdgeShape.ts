/**
 * W83 E1: the 경계 모양 kept in the tileset's own folder (`edgeshape.json`): its values and each piece's 붓 고침. No file =
 * the 앱 제시 모양 shown and nothing changed (old tilesets keep their straight shape everywhere else). The game bundle is
 * the same as before: only the 16 pieces' pictures follow the shape.
 */
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { EDGE_SHAPE_FILE, edgeFileProblem, edgeHasSidePaint, withEdgeSideDefaults, type TileEdgeFile } from '../../shared/tileEdgeShape'
import type { TileEdgeView } from '../../shared/tileEdgeView'
import { hasTestMap } from '../../shared/tileTestMap'
import { openAsset, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { canonicalJson } from '../hash'
import { openLibrary } from '../library'
import { readTileRequest } from '../stages/kinds'
import { EMPTY_TEST_MAP_SIDE, inTurn, readTestMapFile, sideOf } from './tileTestMap'

export { EDGE_SHAPE_FILE }

const filePath = (asset: AssetHandle): string => join(asset.dir, EDGE_SHAPE_FILE)

async function edgeRequest(asset: AssetHandle) {
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset' || request.settings.tileset.layout !== 16) return null
  return { tileset: request.settings.tileset, palette: request.defaults.palette ?? [] }
}

const gridOf = (tileset: { tileSize: number; view: string }) =>
  ({ width: tileset.tileSize, height: tileset.view === 'quarter' ? Math.ceil(tileset.tileSize / 2) : tileset.tileSize })

async function readFile(asset: AssetHandle, grid: { width: number; height: number }): Promise<TileEdgeFile | null> {
  if (!(await exists(filePath(asset)))) return null
  const value = await readJson(filePath(asset))
  const problem = edgeFileProblem(value, grid)
  if (problem) throw new Error(problem)
  return value as TileEdgeFile
}

/** Null for an asset with no 경계 모양 (not a 16-piece tileset). */
export async function readEdgeShape(root: string, assetId: string): Promise<TileEdgeView | null> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await edgeRequest(asset)
  if (!request) return null
  const { tileset, palette } = request
  const [file, upper, lower, map] = await Promise.all([
    readFile(asset, gridOf(tileset)),
    sideOf(asset, 'upper', tileset.upper.source === 'words'),
    tileset.lower.source === 'empty' ? EMPTY_TEST_MAP_SIDE : sideOf(asset, 'lower', tileset.lower.source === 'words'),
    hasTestMap(tileset) ? readTestMapFile(asset) : Promise.resolve(null)
  ])
  return { file, tileSize: tileset.tileSize, quarter: tileset.view === 'quarter', side: edgeHasSidePaint(tileset), palette, upper, lower, map }
}

// Undoing the first save removes the file. Another shape can then have the same revision as the old one.
async function checkBase(asset: AssetHandle, request: NonNullable<Awaited<ReturnType<typeof edgeRequest>>>, revision: number, base: TileEdgeFile | null): Promise<void> {
  const current = await readFile(asset, gridOf(request.tileset))
  const conflict = '경계 모양이 다른 곳에서 바뀌었습니다. 다시 열어 주세요.'
  if ((current?.revision ?? 0) !== revision) throw new Error(conflict)
  if (!current && base === null && revision === 0) return
  if (!base || base.revision !== revision) throw new Error(conflict)
  if (!current || canonicalJson(current.brush) !== canonicalJson(base.brush)) throw new Error(conflict)
  const values = withEdgeSideDefaults(current.values, edgeHasSidePaint(request.tileset), request.palette)
  // Compare persisted JSON. Optional side values cleared to undefined are omitted on disk.
  if (canonicalJson(values) !== canonicalJson(withEdgeSideDefaults(base.values, edgeHasSidePaint(request.tileset), request.palette))) throw new Error(conflict)
}

/** Saves `next` when the file on disk is still at `next.revision` (no file = 0); the saved file is one revision on. */
export async function saveEdgeShape(root: string, assetId: string, next: TileEdgeFile, base: TileEdgeFile | null): Promise<TileEdgeFile> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await edgeRequest(asset)
  if (!request) throw new Error('경계 모양은 16조각 타일셋에만 있습니다.')
  const { tileset } = request
  const problem = edgeFileProblem(next, gridOf(tileset))
  if (problem) throw new Error(problem)
  if (next.values.side && !edgeHasSidePaint(tileset)) {
    throw new Error('위 · 아래 · 옆은 아래쪽이 빈 곳인 옆모습 타일셋에서 조절합니다.')
  }
  return inTurn(filePath(asset), async () => {
    await checkBase(asset, request, next.revision, base)
    const saved: TileEdgeFile = { schemaVersion: 1, revision: next.revision + 1, values: next.values, brush: next.brush }
    await writeJsonAtomic(filePath(asset), saved)
    return saved
  })
}

/** Undo the first save only while that revision is still current. */
export async function removeEdgeShape(root: string, assetId: string, revision: number, base: TileEdgeFile | null): Promise<void> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const request = await edgeRequest(asset)
  if (!request) throw new Error('경계 모양은 16조각 타일셋에만 있습니다.')
  await inTurn(filePath(asset), async () => {
    await checkBase(asset, request, revision, base)
    await rm(filePath(asset), { force: true })
  })
}
