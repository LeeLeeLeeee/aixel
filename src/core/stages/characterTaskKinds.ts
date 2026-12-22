import { isPortrait } from '../../shared/initialPose'
import { assetBodyPlan } from '../../shared/bodyPlan'
import type { CharacterTaskId } from '../../shared/characterTasks'
import { RIG_STAGES } from '../../shared/rig'
import { PIXEL_CHARACTER_BASE } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { StageStore } from '../stage'

export async function characterTaskIds(asset: AssetHandle): Promise<CharacterTaskId[]> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel' || isPortrait(asset.meta.composition)) return []
  // A one-picture character with a model and a part rig keeps the pose task.
  if (await hasPoseTask(asset)) return ['design', 'pixel', 'pose']
  if (await startedAtTouch(asset)) return []
  return ['design', 'pixel']
}

export async function hasPoseTask(asset: AssetHandle): Promise<boolean> {
  const { kind, method, mannequin, partRig, partRigAdded } = asset.meta
  return kind === 'character' && method === 'pixel' && !!mannequin && !!partRig && !!assetBodyPlan(asset.meta) &&
    (!partRigAdded || (await new StageStore(asset, RIG_STAGES[1]).listVersions()).length > 0)
}

/** One-picture imports start at 손질 and keep the stage screens until they have a 픽셀 original or a pose task. */
export async function startedAtTouch(asset: AssetHandle): Promise<boolean> {
  const [, pixelId, , touchId] = PIXEL_CHARACTER_BASE
  const pixel = new StageStore(asset, pixelId)
  if (await pixel.hasDraft() || (await pixel.listVersions()).length) return false
  const touch = new StageStore(asset, touchId)
  return await touch.hasDraft() || (await touch.listVersions()).length > 0
}
