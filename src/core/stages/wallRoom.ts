import { tmpdir } from 'node:os'
import type { TileKindSettings } from '../../shared/tileKinds'
import { openAsset, type AssetHandle } from '../asset'
import { framePng } from '../kinds/run'
import { runTileMode, type TileRunOptions } from '../kinds/tileRun'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { StageStore } from '../stage'
import { exportStageOf } from './kinds'
import { pngUrl } from './pictures'

export async function wallActorPng(asset: AssetHandle, actorId: string | null) {
  if (!actorId) return null
  const actor = await openAsset(asset.lib, actorId)
  const version = await new StageStore(actor, await exportStageOf(actor)).latestVersion()
  return version ? framePng(actor, parsePixelDocument(version.document)) : null
}

export async function wallRoomPreview(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>, document: PixelDocument, options: TileRunOptions) {
  const actor = await wallActorPng(asset, settings.wall.actor)
  const { pictures } = await runTileMode(asset, { mode: 'wall', settings, document, actor, roomOnly: true }, tmpdir(), options)
  const room = pictures.get('review/room.png')
  return room ? pngUrl(room) : null
}
