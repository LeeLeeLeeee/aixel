/**
 * W96 (docs/contracts/w96-box-door.md 4): a 문틀 벌's `exitSet` is its own. gw picks the frame of each side and state by
 * `exitSet`, so a door set whose name another door set or a door frame prop also uses would mix their cells. Door frame
 * props still share one name among themselves (a W95 set is made of several props).
 */
import { openAsset } from '../asset'
import { listAssetIds, type Library } from '../library'
import { PAINT_METHOD } from '../methods/paint'
import { readPaintSettings } from '../methods/paint/settings'
import { readKindRequest, readTileRequest } from '../stages/kinds'
import type { ExitSetRow } from '../../shared/exitSets'
export { exitSetClash } from '../../shared/exitSets'

/** { assetId, name, kind, exitSet } of every door set and door frame prop of the library that names a set. */
export async function libraryExitSets(lib: Library): Promise<ExitSetRow[]> {
  const rows = await Promise.all((await listAssetIds(lib)).map(async (assetId) => {
    const asset = await openAsset(lib, assetId).catch(() => null)
    if (asset?.meta.kind === 'door') {
      const settings = (await readTileRequest(asset).catch(() => null))?.settings
      return settings?.kind === 'door' && settings.door.exitSet ? { assetId, name: asset.meta.name, kind: 'door' as const, exitSet: settings.door.exitSet } : null
    }
    if (asset?.meta.kind !== 'prop') return null
    const settings = asset.meta.method === PAINT_METHOD ? await readPaintSettings(asset).catch(() => null) : (await readKindRequest(asset).catch(() => null))?.settings
    const exitSet = settings?.kind === 'prop' ? settings.prop.exitSet : undefined
    return exitSet ? { assetId, name: asset.meta.name, kind: 'prop' as const, exitSet } : null
  }))
  return rows.filter((row) => row !== null)
}
