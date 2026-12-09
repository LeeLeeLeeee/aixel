import { join } from 'node:path'
import { parseFinishSettings, type FinishSettings } from '../shared/finish'
import type { AssetHandle } from './asset'
import { exists, readJson } from './fsx'
import { libraryPaths } from './library'

/** The published bundle's effect setting (none: off), or undefined when nothing was sent yet. */
export async function sentFinish(asset: AssetHandle): Promise<FinishSettings | null | undefined> {
  const path = join(libraryPaths.export(asset.lib.root, asset.meta.assetId), 'export.json')
  if (!await exists(path)) return undefined
  const raw = await readJson(path).catch(() => null) as { finish?: unknown } | null
  if (!raw) return undefined
  try {
    return raw.finish === undefined ? null : parseFinishSettings(raw.finish, 'export.json finish')
  } catch {
    return null
  }
}
