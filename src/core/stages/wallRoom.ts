import { tmpdir } from 'node:os'
import { isBoxWall, type BoxWallGuides, type TileKindSettings } from '../../shared/tileKinds'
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

async function floorVersion(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>) {
  const floorId = isBoxWall(settings.wall) ? settings.wall.floor : null
  if (!floorId) return null
  const floor = await openAsset(asset.lib, floorId)
  const version = await new StageStore(floor, await exportStageOf(floor)).latestVersion()
  return version ? { floor, version } : null
}

/** Which floor a box wall's sample rooms and floor checks use now: the chosen asset's newest confirmed version. null without one. */
export async function wallFloorJudged(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>): Promise<string | null> {
  const found = await floorVersion(asset, settings)
  return found ? `${found.floor.meta.assetId}@${found.version.version}:${found.version.documentHash}` : null
}

/**
 * W95: the floor under a box wall's sample rooms and floor checks, from the newest confirmed version of the chosen
 * asset: a material's first variant, or a tileset's tile that is all ground (the last of its layout). null without one.
 * `judged` names that version (`wallFloorJudged`).
 */
export async function wallFloor(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>) {
  const found = await floorVersion(asset, settings)
  if (!found) return null
  const { floor, version } = found
  const doc = parsePixelDocument(version.document)
  const png = await framePng(floor, doc, doc.finish?.kind === 'tileset' ? doc.finish.tiles.at(-1) : doc.frames[0].id)
  if (decodePng(png).data.some((alpha, i) => i % 4 === 3 && alpha !== 255)) {
    throw new Error(`바닥 「${floor.meta.name}」의 그림에 투명한 칸이 있습니다. 위에서 본 재질이나 타일셋을 골라 주세요.`)
  }
  return { png, judged: `${floor.meta.assetId}@${version.version}:${version.documentHash}` }
}

const guides = new Map<string, BoxWallGuides>()

/** W95 5-5: where the rim ends and the foot begins in each piece of a box wall's atlas (by rule: one answer per cell size and variant count). */
export async function boxWallGuides(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>, document: PixelDocument, options: TileRunOptions) {
  const key = `${settings.wall.view}:${settings.wall.tileSize}:${document.height}`
  const known = guides.get(key)
  if (known) return known
  const { result } = await runTileMode(asset, { mode: 'wall', settings, document, actor: null, guidesOnly: true }, tmpdir(), options)
  if (result.guides) guides.set(key, result.guides)
  return result.guides
}

export async function wallRoomPreview(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' }>, document: PixelDocument, options: TileRunOptions) {
  const actor = await wallActorPng(asset, settings.wall.actor)
  const floor = (await wallFloor(asset, settings))?.png
  const { pictures } = await runTileMode(asset, { mode: 'wall', settings, document, actor, floor, roomOnly: true }, tmpdir(), options)
  const room = pictures.get('review/room.png')
  return room ? pngUrl(room) : null
}
