import { tmpdir } from 'node:os'
import { isBoxWall, type TileKindSettings } from '../../shared/tileKinds'
import { openAsset, type AssetHandle } from '../asset'
import { framePng } from '../kinds/run'
import { runTileMode, type TileRunOptions } from '../kinds/tileRun'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { decodePng } from '../png'
import { StageStore } from '../stage'
import { exportStageOf } from './kinds'
import { pngUrl } from './pictures'

export async function wallActorPng(asset: AssetHandle, actorId: string | null) {
  if (!actorId) return null
  const actor = await openAsset(asset.lib, actorId)
  const version = await new StageStore(actor, await exportStageOf(actor)).latestVersion()
  return version ? framePng(actor, parsePixelDocument(version.document)) : null
}

/**
 * W95: the floor under a box wall's sample rooms and floor checks, from the newest confirmed version of the chosen
 * asset: a material's first variant, or a tileset's tile that is all ground (the last of its layout). null without one.
 */
export async function wallFloorPng(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>) {
  const floorId = isBoxWall(settings.wall) ? settings.wall.floor : null
  if (!floorId) return null
  const floor = await openAsset(asset.lib, floorId)
  const version = await new StageStore(floor, await exportStageOf(floor)).latestVersion()
  if (!version) return null
  const doc = parsePixelDocument(version.document)
  const png = await framePng(floor, doc, doc.finish?.kind === 'tileset' ? doc.finish.tiles.at(-1) : doc.frames[0].id)
  if (decodePng(png).data.some((alpha, i) => i % 4 === 3 && alpha !== 255)) {
    throw new Error(`바닥 「${floor.meta.name}」의 그림에 투명한 칸이 있습니다. 위에서 본 재질이나 타일셋을 골라 주세요.`)
  }
  return png
}

export async function wallRoomPreview(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>, document: PixelDocument, options: TileRunOptions) {
  const actor = await wallActorPng(asset, settings.wall.actor)
  const floor = await wallFloorPng(asset, settings)
  const { pictures } = await runTileMode(asset, { mode: 'wall', settings, document, actor, floor, roomOnly: true }, tmpdir(), options)
  const room = pictures.get('review/room.png')
  return room ? pngUrl(room) : null
}
