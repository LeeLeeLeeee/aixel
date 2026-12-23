/**
 * W96 문틀 벌 (docs/contracts/w96-box-door.md): the pinned wall set a door set is drawn for, and that wall set's floor
 * for the sample rooms.
 */
import { execFile } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { DOOR_WALL_SLOT, isBoxWall, type TileKindSettings } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import type { InputRef } from '../stage'
import { tileStageSpec } from '../kinds/tileRun'
import { pinnedAssetInputs, readAssetOutput } from './assetInputs'
import { readTileRequest } from './kinds'
import type { PreparedStageRun } from './runs'
import { wallFloor } from './wallRoom'

const runProcess = promisify(execFile)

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

export interface DoorLeafReport {
  need: number
  /** The mean colour of each wall the closed leaf stands in, and of the floor. */
  walls: Record<string, string>
  floor: string
  leaves: Record<string, { ok: boolean; text: string }>
}

/**
 * W185: 05's 「닫힌 문짝 구별」 on the leaves drawn so far, while they can still be drawn again. Null when the leaf comes
 * from a material: the app lights that one apart from the wall itself.
 */
export async function doorLeafReport(prepared: PreparedStageRun, folder: string, candidates: string[]): Promise<DoorLeafReport | null> {
  const { asset, spec: { defaults: { palette, maxColors } }, pythonPath, resourceRoot } = prepared
  const settings = (await readTileRequest(asset))?.settings
  if (settings?.kind !== 'door' || !settings.door.leafWords) return null
  if (!pythonPath) throw new Error('문짝과 벽의 색 차이를 잴 Python을 설정해 주세요.')
  const wall = await doorWall(asset, prepared, settings)
  await writeFile(join(folder, 'wall.png'), wall.png)
  await rm(join(folder, 'floor.png'), { force: true })
  if (wall.floor) await writeFile(join(folder, 'floor.png'), wall.floor)
  await writeFile(join(folder, 'door-leaf.json'), JSON.stringify({ kindSpec: tileStageSpec(settings), palette, maxColors, candidates }))
  const { stdout } = await runProcess(pythonPath, ['-B', join(resourceRoot, 'python', 'stage.py'), '--door-leaf', folder], { cwd: folder })
  return JSON.parse(stdout) as DoorLeafReport
}
