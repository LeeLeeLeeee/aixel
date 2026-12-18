import type { AssetInputSlot } from '../../shared/assetInputs'
import type { StageDef } from '../../shared/stages'
import {
  MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, TILESET_MOTION_STAGE, WALL_FINISH_STAGE, materialCanvas, tileKindSettingsProblem,
  tilesetCanvas, wallSlots, isBoxWall, BOX_WALL_MATERIAL_SLOT, type TileKind, type TileKindSettings
} from '../../shared/tileKinds'
import { TOUCH } from '../stages/character'
import { base, withCanvas } from './registry'
import type { TileKindStages } from './tileRegistry'

export function isTileKind(kind: string): kind is TileKind {
  return kind === 'material' || kind === 'tileset' || kind === 'wall'
}

export function tileInputSlots(settings: TileKindSettings): AssetInputSlot[] {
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
        settings.kind === 'tileset' ? tilesetCanvas(settings.tileset) : wallSlots(settings.wall)
      const view = settings.kind === 'material' ? settings.material.view : settings.kind === 'tileset' ? settings.tileset.view : settings.wall.view
      const fit = settings.kind === 'material' ? 'tile' : settings.kind === 'tileset' ? 'island' : isBoxWall(settings.wall) ? 'box-wall' : 'wall'
      return { ...withCanvas(profile, { width: canvas.width, height: canvas.height }, canvas.height, fit), view: view === 'top-down' ? 'top' : 'side', ...(settings.kind === 'wall' && { camera: view }) }
    },
    graph(asset, request) {
      const finish: StageDef = {
        id, label: '마무리', branch: 'base', runner: 'script', inputs: [TOUCH],
        candidates: false, editable: kind !== 'wall', autoNext: null, kindPanel: kind,
        ...(kind === 'wall' ? {} : { redoRunner: 'ai' })
      }
      // M41 (m41-tile-motion.md 1-3): a moving tileset gets 06 움직임 after 05. Which of the two is sent is
      // `stageGraph`'s to say (06 only once it has a confirmed version).
      const moving = request.settings.kind === 'tileset' && request.settings.tileset?.motion === 'scroll'
      const motion: StageDef = {
        id: TILESET_MOTION_STAGE, label: '움직임', branch: 'base', runner: 'script', inputs: [TILESET_FINISH_STAGE],
        candidates: false, editable: false, autoNext: null, kindPanel: 'tile-motion'
      }
      return { kind, method: asset.meta.method, stages: [...base(kind), finish, ...(moving ? [motion] : [])], exportStage: moving ? TILESET_MOTION_STAGE : id }
    },
    exportStage: () => id,
    assetInputs: (request) => tileInputSlots(request.settings)
  }
}

export const TILE_KIND_STAGES: Readonly<Record<TileKind, TileKindStages>> = {
  material: entry('material', MATERIAL_FINISH_STAGE),
  tileset: entry('tileset', TILESET_FINISH_STAGE),
  wall: entry('wall', WALL_FINISH_STAGE)
}
