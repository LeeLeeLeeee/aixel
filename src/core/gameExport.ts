import { join } from 'node:path'
import type { AssetHandle } from './asset'
import { exists } from './fsx'
import { libraryPaths } from './library'

export function checkedGameId(id: string): string {
  if (typeof id !== 'string' || !id.trim() || id.startsWith('.') || /[\\/:\0]/.test(id)) throw new Error('받는 게임 ID가 올바르지 않습니다.')
  return id
}

export function gameExportDir(root: string, assetId: string, gameId?: string | null): string {
  return gameId == null ? libraryPaths.export(root, assetId) : join(root, 'exports-by-game', checkedGameId(gameId), assetId)
}

/** Once a dedicated copy exists for the original game, a default send must update that copy. */
export async function exportTargetId(asset: AssetHandle, selected?: string | null): Promise<string | null> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') return null
  if (selected != null) return checkedGameId(selected)
  const own = asset.meta.profile?.gameId
  return own && await exists(join(gameExportDir(asset.lib.root, asset.meta.assetId, own), 'export.json')) ? own : null
}
