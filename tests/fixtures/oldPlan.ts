import { resolve } from 'node:path'
import { motionIdFor, openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { JsonValue } from '../../src/shared/json'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { encodePng, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { basisReference, drawnReference, motionReferenceImage, motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { poseSession } from '../../src/core/stages/motionPose'
import { draftForPlan, planRows } from '../../src/core/stages/plannedMotion'
import { versionRef } from '../../src/core/stages/state'
import { planKeys, type AiPlanCut } from '../../src/shared/motionPlan'
import type { Direction } from '../../src/shared/rig'

/**
 * A motion as aixel made it before poses came first (W99 k4): the AI's plan in words and, unless `drawn` is false, the
 * cuts it drew from it. `cuts` empty: the plan was asked for and never answered.
 */
export async function oldPlan(lib: Library, assetId: string, input: { name: string; cuts: AiPlanCut[]; loop?: boolean; drawn?: boolean; dir?: Direction; of?: string; picture?: Rgba }) {
  const asset = await openAsset(lib, assetId)
  const { name, cuts, loop = false, dir, of } = input
  const source = (dir ? await drawnReference(asset, dir) : await basisReference(asset))!
  const stage = new StageStore<PixelDocument>(asset, motionStageId(motionIdFor(asset.meta, name)))
  const ref = versionRef(asset, source)
  const drawn = input.drawn !== false && cuts.length > 0
  const settings: MotionSettings = {
    request: { name, description: name, frameCount: cuts.length, loop }, ...(dir && { dir, of }), source: ref,
    plan: { kind: 'draw', rows: planRows(cuts) },
    aiPlan: {
      state: cuts.length ? 'ready' : 'planning', cuts, reference: { name: '없음' },
      ...(source.stageId !== '06-parts' && !dir && { basis: 'draw' as const }), ...(drawn && { drawn: planKeys(cuts, loop) })
    }
  }
  await writeJsonAtomic(settingsPath(stage), settings as unknown as JsonValue)
  await saveAssetMeta(asset)
  if (drawn) {
    const image = await asset.blobs.put(encodePng(input.picture ?? await motionReferenceImage(asset, source.document, dir)), 'png')
    const { directions: _directions, ...base } = source.document
    const document = draftForPlan(base, cuts, name, loop)
    document.layers = [{ id: 'cuts', kind: 'pixel', visible: true, name: '컷', cels: Object.fromEntries(cuts.map(({ cutId }) => [cutId, { image, x: 0, y: 0, z: 0 }])) }]
    await stage.createDraft(document, 'run:old-plan', { inputs: [ref], startedFrom: null, runId: 'old-plan' })
  }
  return { stage, stageId: stage.stageId }
}

export const planCuts = (n: number): AiPlanCut[] =>
  Array.from({ length: n }, (_, i) => ({ cutId: `p00000${i + 1}`, durationMs: 120, poseText: `자세 ${i + 1}`, grounded: true }))

/** W166: a motion whose poses are set from the 기본 동작 `template` and whose cuts wait to be drawn. */
export async function posedMotion(lib: Library, assetId: string, name: string, template: string) {
  const target = { root: lib.root, assetId }
  const options = { resourceRoot: resolve('.'), pythonPath: process.env.AIXEL_TEST_PYTHON }
  const { view } = await poseSession(target, { type: 'create', name, request: '', template }, options)
  await poseSession(target, { type: 'draw', id: view!.id, hash: view!.hash }, options)
}
