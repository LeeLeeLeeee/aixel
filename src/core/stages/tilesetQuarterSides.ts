import { join } from 'node:path'
import { parseQuarterSides, type TilesetQuarterSidesView } from '../../shared/quarterSides'
import { tilesetQuarterSides } from '../../shared/tileKinds'
import { openAsset } from '../asset'
import { writeJsonAtomic } from '../fsx'
import { openLibrary, readProfile } from '../library'
import { readTileRequest } from './kinds'
import { graphLock } from './state'

type AssetTarget = { root: string; assetId: string }

export async function readTilesetQuarterSides(target: AssetTarget): Promise<TilesetQuarterSidesView> {
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const settings = (await readTileRequest(asset))?.settings
  if (settings?.kind !== 'tileset' || settings.tileset.view !== 'quarter') return { floorThickness: 0 }
  const gameId = asset.meta.profile?.gameId
  const profile = gameId ? await readProfile(asset.lib, gameId).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }) : null
  const quarterSides = tilesetQuarterSides(settings.tileset)
  return { floorThickness: profile?.floorThickness ?? 0, ...(quarterSides && { quarterSides }) }
}

export async function setTilesetQuarterSides(target: AssetTarget, value: unknown): Promise<void> {
  const quarterSides = parseQuarterSides(value)
  if (value !== null && !quarterSides) throw new Error('옆면 밝기, 덮개 길이와 색을 확인해 주세요.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  await graphLock(asset, async () => {
    const request = await readTileRequest(asset)
    if (request?.settings.kind !== 'tileset' || request.settings.tileset.view !== 'quarter') {
      throw new Error('쿼터뷰 타일셋에서만 옆면을 설정할 수 있습니다.')
    }
    const { quarterSides: _old, ...tileset } = request.settings.tileset
    await writeJsonAtomic(join(asset.dir, 'kind-request.json'), {
      ...request, settings: { kind: 'tileset', tileset: { ...tileset, ...(quarterSides && { quarterSides }) } }
    })
  })
}
