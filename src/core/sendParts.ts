import type { ExportHistoryEntry, SendParts } from '../shared/exportPreview'
import {
  EFFECT_FINISH_STAGE, isItemAnimationStage, ITEM_FINISH_STAGE, ITEM_POSES_STAGE,
  PROP_ANIMATION_STAGE, PROP_FINISH_STAGE, PROP_STATES_STAGE
} from '../shared/kinds'
import { TILESET_FINISH_STAGE, TILESET_MOTION_STAGE } from '../shared/tileKinds'
import { openAsset, type AssetHandle } from './asset'
import { bundleHistory, readPublishedBundle } from './exportBundle'
import { confirmedItemAnimation } from './kinds/itemAnimation'
import { pendingPropAnimation, propAnimationOf, propAnimationWhy } from './kinds/propAnimation'
import { hashJson } from './hash'
import type { Library } from './library'
import type { PixelDocument } from './methods/pixel/document'
import { StageStore } from './stage'
import { pinnedAssetInputs } from './stages/assetInputs'
import { exportStageOf } from './stages/kinds'

interface Part { key: string; label: string; version: number; cuts?: number }
type Mark = ExportHistoryEntry['stages'][number]
const animation = ({ stageId }: Mark): boolean => stageId === PROP_ANIMATION_STAGE || isItemAnimationStage(stageId)
const baseStage: Record<string, string> = {
  [PROP_STATES_STAGE]: PROP_FINISH_STAGE, [ITEM_POSES_STAGE]: ITEM_FINISH_STAGE, [TILESET_MOTION_STAGE]: TILESET_FINISH_STAGE
}
const labels: Record<string, string> = {
  [PROP_FINISH_STAGE]: '그림', [PROP_STATES_STAGE]: '상태', [ITEM_FINISH_STAGE]: '아이콘', [ITEM_POSES_STAGE]: '자세',
  [TILESET_FINISH_STAGE]: '타일셋', [TILESET_MOTION_STAGE]: '움직임'
}

/** Reconstruct a previous bundle from its own marks and pins, never from today's selected materials or animation. */
async function partsOf(asset: AssetHandle, main: Mark, previous?: Mark[]): Promise<Part[]> {
  const read = ({ stageId, version }: Mark) => new StageStore<PixelDocument>(asset, stageId).readVersion(version)
  const { stageId, version } = main
  const part: Part = { key: stageId, label: labels[stageId] ?? '', version }
  const parts = [part]
  if (!part.label && stageId !== EFFECT_FINISH_STAGE) return parts
  const sent = await read(main)
  const source = sent.inputs.find(input => input.assetId === asset.meta.assetId && input.stageId === baseStage[stageId])
  if (source) parts.unshift({ key: source.stageId, label: labels[source.stageId], version: source.version })
  if (stageId === EFFECT_FINISH_STAGE && !sent.document.layered) part.cuts = sent.document.frames?.length
  if (asset.meta.kind === 'tileset') {
    const finish = sent.document.finish
    const motion = finish?.kind === 'tileset' ? finish.motion : null
    part.cuts = motion?.cuts
    const material = async (slot: string, ref: { assetId: string; version: number }): Promise<void> => {
      const name = (await openAsset(asset.lib, ref.assetId)).meta.name
      parts.push({ key: `${slot}:${ref.assetId}`, label: `${slot} ${name}`, version: ref.version })
    }
    for (const ref of await pinnedAssetInputs(asset, sent)) {
      if (ref.slot === 'upper' || ref.slot === 'lower') await material(ref.slot === 'upper' ? '위 재질' : '아래 재질', ref)
    }
    if (motion?.patternFrom === 'material' && motion.material) await material('무늬', motion.material)
    return parts
  }
  if (asset.meta.kind !== 'item' && asset.meta.kind !== 'prop') return parts
  const item = asset.meta.kind === 'item'
  const prior = previous?.find(animation)
  const picture = source ? await read(source) : sent
  const clip = previous ? prior && await read(prior)
    : item ? await confirmedItemAnimation(asset, picture)
    : await propAnimationWhy(asset) ? null : (await propAnimationOf(asset, picture))?.version
  if (clip) parts.push({ key: clip.stageId, label: item ? '배치 애니메이션' : '성공 연출', version: clip.version, cuts: clip.document.frames.length })
  return parts
}

const stampOf = (parts: Part[]): string => hashJson(parts.map(({ key, version }) => [key, version]))

export async function sendPartsStamp(asset: AssetHandle, version: number): Promise<string> {
  return stampOf(await partsOf(asset, { stageId: await exportStageOf(asset), version }))
}

export async function readSendParts(lib: Library, assetId: string, version: number): Promise<SendParts> {
  const asset = await openAsset(lib, assetId)
  const stageId = await exportStageOf(asset)
  const current = await partsOf(asset, { stageId, version })
  const published = await readPublishedBundle(asset)
  const marks = published && (await bundleHistory(asset, published)).find(entry => entry.exportVersion === published.exportJson.exportVersion)?.stages
  const main = marks?.find(mark => !animation(mark))
  const before = main && marks ? await partsOf(asset, main, marks) : []
  const parts = current.map(({ key, label, version, cuts }) => {
    const last = before.find(part => part.key === key)
    const from = last?.cuts && last.cuts !== cuts ? `${last.cuts}컷 → ` : ''
    const text = `${label ? label + ' ' : ''}${version}판${cuts ? `(${from}${cuts}컷)` : ''}`
    return { text, changed: (!published || !!main) && version !== last?.version }
  })
  for (const old of before) {
    if (old.label && !current.some(part => part.label === old.label)) parts.push({ text: `${old.label} 제외`, changed: true })
  }
  const pending = await pendingPropAnimation(asset)
  const note = pending ? `성공 연출 작업본 ${pending.count}컷 · 보낼 때 선택`
    : !published ? '처음 보냄' : !main ? '지난 판 확인 못 함' : parts.some(part => part.changed) ? undefined : '달라진 판 없음'
  return { parts, note, stamp: stampOf(current) }
}
