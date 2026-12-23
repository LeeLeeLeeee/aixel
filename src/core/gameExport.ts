import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { copiedPerGame } from '../shared/kinds'
import type { AssetHandle } from './asset'
import { exists, readJson } from './fsx'
import { libraryPaths } from './library'

export function checkedGameId(id: string): string {
  if (typeof id !== 'string' || !id.trim() || id.startsWith('.') || /[\\/:\0]/.test(id)) throw new Error('받는 게임 ID가 올바르지 않습니다.')
  return id
}

export function gameExportDir(root: string, assetId: string, gameId?: string | null): string {
  return gameId == null ? libraryPaths.export(root, assetId) : join(root, 'exports-by-game', checkedGameId(gameId), assetId)
}

// A stopped swap may leave the previous edition under its temporary name.
// Readers can still use it. Only the writer holding the export lock restores it.
export async function publishedGameDir(asset: AssetHandle, gameId: string | null): Promise<string> {
  const dir = gameExportDir(asset.lib.root, asset.meta.assetId, gameId)
  if (!gameId || await exists(dir) || !await exists(dirname(dir))) return dir
  let latest = 0
  let found = dir
  for (const entry of await readdir(dirname(dir), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\.old-[0-9a-f]{8}$/.test(entry.name)) continue
    const folder = join(dirname(dir), entry.name)
    const manifest = await readJson(join(folder, 'export.json')).catch(() => null) as {
      libraryId: string; assetId: string; kind: string; targetProfile?: { gameId: string }; exportVersion: number
    } | null
    if (manifest?.libraryId !== asset.lib.info.libraryId || manifest.assetId !== asset.meta.assetId ||
        manifest.kind !== asset.meta.kind || manifest.targetProfile?.gameId !== gameId ||
        !Number.isSafeInteger(manifest.exportVersion) || manifest.exportVersion <= latest) continue
    latest = manifest.exportVersion
    found = folder
  }
  return found
}

/**
 * Once a dedicated copy exists for the original game, a default send must update that copy.
 * The other kinds keep `exports/` for the game they were made with; only another game gets its own copy.
 */
export async function exportTargetId(asset: AssetHandle, selected?: string | null): Promise<string | null> {
  if (copiedPerGame(asset.meta.kind)) {
    const made = asset.meta.profile?.gameId
    const canChooseTarget = made || asset.meta.kind === 'door' || asset.meta.kind === 'effect' || asset.meta.kind === 'wall'
    return canChooseTarget && selected != null && selected !== made ? checkedGameId(selected) : null
  }
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') return null
  if (selected != null) return checkedGameId(selected)
  const own = asset.meta.profile?.gameId
  return own && await exists(join(await publishedGameDir(asset, own), 'export.json')) ? own : null
}
