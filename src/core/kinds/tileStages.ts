import type { AssetInputSlot } from '../../shared/assetInputs'
import type { StageDef } from '../../shared/stages'
import {
  MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, TILESET_MOTION_STAGE, WALL_FINISH_STAGE, tilesetDrawsPack, materialCanvas, tileKindSettingsProblem,
  tilesetCanvas, wallSlots, isBoxWall, BOX_WALL_MATERIAL_SLOT, DOOR_FINISH_STAGE, DOOR_LEAF_SLOT, DOOR_WALL_SLOT, doorCanvas, type TileKind, type TileKindSettings
} from '../../shared/tileKinds'
import { TOUCH } from '../stages/character'
import { base, withCanvas } from './registry'
import type { TileKindStages } from './tileRegistry'

export function isTileKind(kind: string): kind is TileKind {
  return kind === 'material' || kind === 'tileset' || kind === 'wall' || kind === 'door'
}

export function tileInputSlots(settings: TileKindSettings): AssetInputSlot[] {
  // A door always takes its wall set. Its leaf can come from a confirmed material or a design run.
  if (settings.kind === 'door') {
    return [
      { id: DOOR_WALL_SLOT, label: '벽 세트', stageId: '01-design', shape: 'picture', kinds: ['wall'], required: true },
      ...(settings.door.leaf ? [{ id: DOOR_LEAF_SLOT, label: '문짝 재질', stageId: '01-design', shape: 'picture' as const, kinds: ['material' as const], required: true }] : [])
    ]
  }
  // W95: a box wall made from a material asset takes it on 01 (every variant of its confirmed version).
  if (settings.kind === 'wall') {
    return isBoxWall(settings.wall) && settings.wall.material.source === 'asset' ? [{
      id: BOX_WALL_MATERIAL_SLOT, label: '재질', stageId: '01-design', shape: 'picture', kinds: ['material'], required: true
    }] : []
  }
  if (settings.kind !== 'tileset') return []
  const sides = ['upper', 'lower'] as const
  return sides.flatMap((side) => settings.tileset[side].source === 'asset' ? [{
    id: side, label: side === 'upper' ? '위 재질' : '아래 재질', stageId: '01-design',
    shape: 'picture', kinds: ['material'], required: true
  }] : [])
}

function entry(kind: TileKind, id: string): TileKindStages {
  return {
    kind,
    defaults(settings, profile) {
      if (settings.kind !== kind) throw new Error('종류와 설정이 맞지 않습니다')
      const problem = tileKindSettingsProblem(settings)
      if (problem) throw new Error(problem)
      const canvas = settings.kind === 'material' ? materialCanvas(settings.material) :
        settings.kind === 'tileset' ? tilesetCanvas(settings.tileset) : settings.kind === 'door' ? doorCanvas(settings.door) : wallSlots(settings.wall)
      const view = settings.kind === 'material' ? settings.material.view : settings.kind === 'tileset' ? settings.tileset.view
        : settings.kind === 'door' ? settings.door.view : settings.wall.view
      const fit = settings.kind === 'material' ? 'tile' : settings.kind === 'tileset' ? 'island' : settings.kind === 'door' ? 'box-door'
        : isBoxWall(settings.wall) ? 'box-wall' : 'wall'
      return { ...withCanvas(profile, { width: canvas.width, height: canvas.height }, canvas.height, fit), view: view === 'top-down' ? 'top' : 'side', ...((settings.kind === 'wall' || settings.kind === 'door') && { camera: view }) }
    },
    graph(asset, request) {
      const finish: StageDef = {
        id, label: '마무리', branch: 'base', runner: 'script', inputs: [TOUCH],
        candidates: false, editable: kind !== 'wall' && kind !== 'door', autoNext: null, kindPanel: kind,
        ...(kind === 'wall' || kind === 'door' ? {} : { redoRunner: 'ai' })
      }
      const nativeTiles = request.settings.kind === 'tileset' && asset.meta.nativeTiles
      const pack = nativeTiles && request.settings.kind === 'tileset' && tilesetDrawsPack(request.settings.tileset)
      const finishId = pack ? MATERIAL_FINISH_STAGE : id
      // M41 (m41-tile-motion.md 1-3): a moving tileset gets 06 움직임 after 05. Which of the two is sent is
      // `stageGraph`'s to say (06 only once it has a confirmed version).
      const moving = request.settings.kind === 'tileset' && request.settings.tileset?.motion === 'scroll'
      const motion: StageDef = {
        id: TILESET_MOTION_STAGE, label: '움직임', branch: 'base', runner: 'script', inputs: [finishId],
        candidates: false, editable: false, autoNext: null, kindPanel: 'tile-motion'
      }
      const stages = pack && request.settings.kind === 'tileset' ? [{
        ...finish, id: finishId, inputs: [], kindPanel: request.settings.tileset.view === 'quarter' ? 'tileset' as const : 'material' as const, redoRunner: undefined
      }] : [...base(kind), finish]
      return { kind, method: asset.meta.method, ...(nativeTiles && { nativeTiles }), stages: [...stages, ...(moving ? [motion] : [])], exportStage: moving ? TILESET_MOTION_STAGE : finishId }
    },
    exportStage: () => id,
    assetInputs: (request) => tileInputSlots(request.settings)
  }
}

export const TILE_KIND_STAGES: Readonly<Record<TileKind, TileKindStages>> = {
  material: entry('material', MATERIAL_FINISH_STAGE),
  tileset: entry('tileset', TILESET_FINISH_STAGE),
  wall: entry('wall', WALL_FINISH_STAGE),
  door: entry('door', DOOR_FINISH_STAGE)
}
