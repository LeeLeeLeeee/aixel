import { ITEM_FINISH_STAGE, itemAnimationStage } from '../../shared/kinds'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore, type InputRef, type VersionFile } from '../stage'

export function itemAnimationInput(asset: AssetHandle, source: VersionFile<PixelDocument>): InputRef {
  return { assetId: asset.meta.assetId, stageId: ITEM_FINISH_STAGE, version: source.version, hash: source.documentHash }
}

export function matchesItemAnimationInput(inputs: InputRef[], source: InputRef): boolean {
  return inputs.some(({ assetId, stageId, version, hash }) => assetId === source.assetId && stageId === source.stageId &&
    version === source.version && hash === source.hash)
}

export async function confirmedItemAnimation(asset: AssetHandle, source: VersionFile<PixelDocument>) {
  const stage = new StageStore<PixelDocument>(asset, itemAnimationStage(source.version, asset.meta.finish))
  const latest = await stage.latestVersion()
  return latest && matchesItemAnimationInput(latest.inputs, itemAnimationInput(asset, source)) ? latest : null
}

export const ITEM_ANIMATION_CUTS_WHY = '배치 애니메이션은 컷이 두 개 이상 있어야 확정할 수 있습니다.'
export const ITEM_ANIMATION_SOURCE_WHY = '연결한 마무리가 바뀌었습니다. 마무리에서 배치 애니메이션을 다시 열어 주세요.'
