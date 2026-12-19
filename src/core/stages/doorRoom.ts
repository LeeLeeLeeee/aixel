/**
 * W96 문틀 벌 (docs/contracts/w96-box-door.md): the pinned wall set a door set is drawn for, and that wall set's floor
 * for the sample rooms.
 */
import { DOOR_WALL_SLOT, isBoxWall, type TileKindSettings } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import type { InputRef } from '../stage'
import { pinnedAssetInputs, readAssetOutput } from './assetInputs'
import { readTileRequest } from './kinds'
import { wallFloor } from './wallRoom'

/**
 * The wall set's atlas as pinned on 01 (every later stage reaches it through its inputs), its cell, and its floor's
 * picture when the wall set chose one. Throws when the pin is not a box wall of the door set's cell.
 */
export async function doorWall(asset: AssetHandle, from: { inputs: InputRef[] }, settings: Extract<TileKindSettings, { kind: 'door' }>) {
  const pin = (await pinnedAssetInputs(asset, from)).find(({ slot }) => slot === DOOR_WALL_SLOT)
  if (!pin) throw new Error('벽 세트의 확정 판이 연결되지 않았습니다. 디자인 단계에서 다시 실행해 주세요.')
  const { source, output } = await readAssetOutput(asset.lib.root, pin)
  const wall = await readTileRequest(source)
  if (wall?.settings.kind !== 'wall' || wall.settings.wall.view !== settings.door.view || !isBoxWall(wall.settings.wall) || output.shape !== 'picture') {
    throw new Error(`「${source.meta.name}」은 ${settings.door.view === 'quarter' ? '쿼터뷰' : '탑다운'} 상자 안 벽 세트가 아닙니다.`)
  }
  if (wall.settings.wall.tileSize !== settings.door.tileSize) {
    throw new Error(`벽 세트 「${source.meta.name}」의 한 칸이 ${wall.settings.wall.tileSize}px이라 문틀 벌(${settings.door.tileSize}px)과 맞지 않습니다.`)
  }
  const floor = await wallFloor(source, wall.settings)
  return { source, png: await source.blobs.get(output.picture), floor: floor?.png, actor: wall.settings.wall.actor }
}
