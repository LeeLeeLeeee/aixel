import { expect, test } from '@playwright/test'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { poseSession } from '../../src/core/stages/motionPose'
import { latestReference, motionContext, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { KeyRing } from '../../src/core/ai/keys'
import { takeRun } from '../../src/core/aiDraft'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { directionPartsStage } from '../../src/shared/rig'
import { documentHash, StageStore } from '../../src/core/stage'
import { polishMotion, prepareMotionRun, withMotionAcceptance } from '../../src/core/stages/motionRuns'
import { renderFrame, BODY_KINDS } from '../../src/core/methods/pixel/render'
import { encodePng } from '../../src/core/png'
import { rigLayer } from '../../src/core/stages/rigStages'
import { readPinned } from '../../src/core/stages/state'
import { tallCopy } from './w81AssetFixture'

async function quarterCopy({ fixture, assetId }: Awaited<ReturnType<typeof tallCopy>>) {
  const asset = await openAsset(fixture.library, assetId)
  const spec = await readCharacterSpec(asset)
  await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera: 'quarter', view: 'top' } })
  asset.meta.directionSet = 'quarter'
  asset.meta.directionParts = ['ne']
  await saveAssetMeta(asset)
  // Give 08 its own ground row so accidentally copying 06 cannot pass.
  const parts = (await latestReference(asset, 'rig'))!
  const skeleton = rigLayer(parts.document)!.skeleton!
  skeleton.groundY -= 2
  const ne = new StageStore<PixelDocument>(asset, directionPartsStage('ne'))
  await ne.createDraft(parts.document, 'human', { inputs: parts.inputs, startedFrom: null })
  await ne.commitVersion('human')
  return skeleton.groundY
}

test('B7a · 키 확정 때 본 그림과 다듬기 초안이 같고 방향 바닥이 남는다', async () => {
  test.slow()
  const sample = await tallCopy('B7a 배치')
  const { fixture, assetId } = sample
  try {
    const groundY = await quarterCopy(sample)
    const input = { root: fixture.library.root, assetId }
    const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }
    const { view } = await poseSession(input, { type: 'create', name: '걷기', request: '', values: { cuts: 8, speed: 760, stride: 0.9, bob: 2, swing: 32 } }, options)
    const { directions } = await poseSession(input, { type: 'preview', id: view!.id }, options)
    await poseSession(input, { type: 'confirm', id: view!.id, hash: view!.hash }, options)
    const copy = await openAsset(fixture.library, assetId)
    const target = { ...input, stageId: motionStageId(copy.meta.motions['걷기-ne']) }
    const { stage, asset } = await motionContext(target)
    const settings = await readMotion(stage)
    const cuts = settings.model!.cutIds
    const prepared = await prepareMotionRun({ target, task: { kind: 'stage', polish: { cuts } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } } }, options)
    const plan = prepared.polish!
    expect(plan.cuts).toHaveLength(8)
    const pinned = (await readPinned(asset, settings.source)).document
    expect(rigLayer(pinned)!.skeleton!.groundY).toBe(groundY)
    expect(rigLayer(plan.shaded)?.skeleton?.groundY).toBe(rigLayer(pinned)!.skeleton!.groundY)
    for (const [i, cut] of plan.cuts.entries()) {
      const png = encodePng(await renderFrame(plan.shaded, asset, cut.id, BODY_KINDS))
      expect(directions.find(d => d.dir === 'ne')!.pictures![i]).toBe('data:image/png;base64,' + png.toString('base64'))
    }
    const runId = 'b7a'
    const folder = join(asset.dir, 'runs', runId, 'work')
    await mkdir(folder, { recursive: true })
    let calls = 0
    const ai = await polishMotion(prepared, {
      folder, runId, keys: new KeyRing(), signal: new AbortController().signal,
      progress: () => {}, edit: async () => { calls++ }
    })
    expect(calls).toBe(8)
    const base = prepared.draft!.document
    expect((await openMotion(target)).polish!.frames.every(f => !f.received)).toBe(true)
    await withMotionAcceptance(prepared, () => takeRun({
      stage, base, ai, ctx: asset, runId, draftHash: documentHash(base), picks: [], reason: '다듬기'
    }), undefined, runId)
    const accepted = await openMotion(target)
    expect(accepted.producer).toBe('codex')
    expect(accepted.polish!.frames.every(f => f.received && !f.stale)).toBe(true)
    expect(rigLayer((await stage.readDraft()).document)?.skeleton?.groundY).toBe(rigLayer(pinned)!.skeleton!.groundY)
    await poseSession(input, { type: 'look', id: view!.id, dir: 'ne', amount: 1 }, options)
    expect((await openMotion(target)).polish!.frames.some(f => f.stale)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})
