import type { AssetHandle } from '../asset'
import { sentFinish } from '../exportFinish'
import type { PixelDocument } from '../methods/pixel/document'
import { finishOn, finishWords, sameFinish } from '../../shared/finish'
import { EFFECT_FINISH_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE, PROP_STATES_STAGE } from '../../shared/kinds'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../../shared/rig'
import type { AssetFinishView, StageFinish } from '../../shared/stages'
import { exportStageOf } from './kinds'

/** Stages whose pictures go to the game (base picture, directions, a kind's sheets): their previews can show 「마무리 후」. */
const SENT_STAGES: readonly string[] = ['04-touch', RIG_STAGES[1], DIRECTIONS_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE, PROP_STATES_STAGE, EFFECT_FINISH_STAGE]

/** The asset's setting, and a line when the bundle in the game went out with another one (sending again is not required). */
export async function assetFinishView(asset: AssetHandle): Promise<AssetFinishView> {
  const settings = finishOn(asset.meta.finish) ? asset.meta.finish : null
  const sent = await sentFinish(asset)
  return {
    settings,
    sent: sent === undefined || sameFinish(sent, settings) ? null
      : `보낼 때 외곽선 설정이 지난번에 보낸 것과 다릅니다(보낸 것: ${finishWords(sent)}, 지금: ${finishWords(settings)}). 다음에 보낼 때 지금 설정으로 나갑니다.`
  }
}

/** What a stage's or motion's preview needs to show 「마무리 후」, or null when nothing is finished there. */
export async function finishPreviewFor(asset: AssetHandle, stageId: string, doc: PixelDocument | null): Promise<StageFinish | null> {
  if (!doc || !finishOn(asset.meta.finish) || asset.meta.method !== 'pixel') return null
  const motion = stageId.startsWith('motion-')
  if (!motion && !SENT_STAGES.includes(stageId) && stageId !== await exportStageOf(asset)) return null
  return { settings: asset.meta.finish, palette: [...doc.palette] }
}
