import { join } from 'node:path'
import { parseFinishSettings, type FinishSettings } from '../shared/finish'
import type { AssetHandle } from './asset'
import { exists, readJson } from './fsx'
import { gameExportDir, exportTargetId } from './gameExport'

/** The published bundle's effect setting (none: off), or undefined when nothing was sent yet. */
export async function sentFinish(asset: AssetHandle, selected?: string | null): Promise<FinishSettings | null | undefined> {
  const path = join(gameExportDir(asset.lib.root, asset.meta.assetId, await exportTargetId(asset, selected)), 'export.json')
  if (!await exists(path)) return undefined
  const raw = await readJson(path).catch(() => null) as { finish?: unknown } | null
  if (!raw) return undefined
  try {
    return raw.finish === undefined ? null : parseFinishSettings(raw.finish, 'export.json finish')
  } catch {
    return null
  }
}
