import { join } from 'node:path'
import type { AssetHandle } from '../asset'
import { exists, readJson } from '../fsx'
import { libraryPaths } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { finishOn, finishWords, parseFinishSettings, sameFinish, type FinishSettings } from '../../shared/finish'
import { EFFECT_FINISH_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE } from '../../shared/kinds'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../../shared/rig'
import type { AssetFinishView, StageFinish } from '../../shared/stages'
import { exportStageOf } from './kinds'

/** Stages whose pictures go to the game (base picture, directions, a kind's sheets): their previews can show 「마무리 후」. */
const SENT_STAGES: readonly string[] = ['04-touch', RIG_STAGES[1], DIRECTIONS_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE, EFFECT_FINISH_STAGE]

/** The `finish` the published bundle went out with (none: off), or undefined when nothing was sent yet. */
async function sentFinish(asset: AssetHandle): Promise<FinishSettings | null | undefined> {
  const path = join(libraryPaths.export(asset.lib.root, asset.meta.assetId), 'export.json')
  if (!await exists(path)) return undefined
  const raw = await readJson(path).catch(() => null) as { finish?: unknown } | null
  if (!raw) return undefined
  try {
    return raw.finish === undefined ? null : parseFinishSettings(raw.finish, 'export.json finish')
  } catch {
    return null
  }
}

/** The asset's setting, and a line when the bundle in the game went out with another one (sending again is not required). */
export async function assetFinishView(asset: AssetHandle): Promise<AssetFinishView> {
  const settings = finishOn(asset.meta.finish) ? asset.meta.finish : null
  const sent = await sentFinish(asset)
  return {
    settings,
    sent: sent === undefined || sameFinish(sent, settings) ? null
      : `마무리 설정이 게임에 보낸 판과 다릅니다(보낸 판: ${finishWords(sent)}, 지금: ${finishWords(settings)}). 다음에 보낼 때 지금 설정으로 나갑니다.`
  }
}

/** What a stage's or motion's preview needs to show 「마무리 후」, or null when nothing is finished there. */
export async function finishPreviewFor(asset: AssetHandle, stageId: string, doc: PixelDocument | null): Promise<StageFinish | null> {
  if (!doc || !finishOn(asset.meta.finish) || asset.meta.method !== 'pixel') return null
  const motion = stageId.startsWith('motion-')
  if (!motion && !SENT_STAGES.includes(stageId) && stageId !== await exportStageOf(asset)) return null
  return { settings: asset.meta.finish, palette: [...doc.palette] }
}
