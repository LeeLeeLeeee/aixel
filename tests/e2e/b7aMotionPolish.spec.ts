import { expect, test } from '@playwright/test'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { confirmMotionGroup, motionGroup, reviewMotionGroup } from '../../src/core/stages/motionGroup'
import { poseSession } from '../../src/core/stages/motionPose'
import { recordPolish, savePolish } from '../../src/core/stages/motionPolishState'
import { keepPolishCut, latestReference, motionContext, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KeyRing } from '../../src/core/ai/keys'
import { takeRun } from '../../src/core/aiDraft'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { directionPartsStage } from '../../src/shared/rig'
import { documentHash, StageStore } from '../../src/core/stage'
import { completeMotionCli, polishMotion, prepareMotionCli, prepareMotionRun, withMotionAcceptance } from '../../src/core/stages/motionRuns'
import { renderFrame, BODY_KINDS } from '../../src/core/methods/pixel/render'
import { encodePng } from '../../src/core/png'
import { rigLayer } from '../../src/core/stages/rigStages'
import { readPinned } from '../../src/core/stages/state'
import { tallCopy } from './w81AssetFixture'

async function directionCopy({ fixture, assetId }: Awaited<ReturnType<typeof tallCopy>>, camera: 'quarter' | 'top-down') {
  const dir = camera === 'quarter' ? 'ne' : 'e'
  const asset = await openAsset(fixture.library, assetId)
  const spec = await readCharacterSpec(asset)
  await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera, view: 'top' } })
  asset.meta.directionSet = camera
  asset.meta.directionParts = [dir]
  await saveAssetMeta(asset)
  // Give 08 its own ground row so accidentally copying 06 cannot pass.
  const parts = (await latestReference(asset, 'rig'))!
  const skeleton = rigLayer(parts.document)!.skeleton!
  skeleton.groundY -= 2
  const other = new StageStore<PixelDocument>(asset, directionPartsStage(dir))
  await other.createDraft(parts.document, 'human', { inputs: parts.inputs, startedFrom: null })
  await other.commitVersion('human')
  return skeleton.groundY
}

test('B7a · 키 확정 때 본 그림과 다듬기 초안이 같고 방향 바닥이 남는다', async () => {
  test.slow()
  const sample = await tallCopy('B7a 배치')
  const { fixture, assetId } = sample
  try {
    const groundY = await directionCopy(sample, 'quarter')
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
    const runs = { assetRuns: async () => [] }
    const group = await motionGroup(target, runs)
    expect(group.waiting).toContain('se')
    expect(group.ready.map(d => d.dir)).toEqual(['ne'])
    expect(group.ready[0].canConfirm).toBe(true)
    const worker = { type: 'cli', choice: { tool: 'claude', model: null, account: null, effort: null } } as const
    const requested: string[] = []
    await reviewMotionGroup(target, group.hash, worker, { ...runs, start: async request => {
      requested.push(request.target.stageId)
      expect(request.seenDraftHash).toBe(accepted.draftHash)
      return { ok: false, error: '가짜 실행', run: null }
    } })
    expect(requested).toEqual([target.stageId])
    await expect(confirmMotionGroup(target, 'old', true, '', runs)).rejects.toThrow('바뀌었습니다')
    const result = await confirmMotionGroup(target, group.hash, true, '', runs)
    expect(result).toEqual({ completed: ['ne'], failed: [] })
    const version = await stage.readVersion(1)
    expect(version).toMatchObject({ source: 'model-draft', review: 'skipped', draftHash: documentHash(plan.shaded), poseVersion: settings.model!.version })
    expect(version.resultChecks).toHaveLength(8)
    expect((await openMotion(target)).versionReview).toBe('검토 안 함')
    await poseSession(input, { type: 'look', id: view!.id, dir: 'ne', amount: 1 }, options)
    const changed = (await openMotion(target)).polish!
    const id = changed.frames.find(f => f.stale)!.id
    await expect(keepPolishCut(target, id, accepted.draftHash!, accepted.polish!.poseStamp, options)).rejects.toThrow('바뀌었습니다')
    const kept = await keepPolishCut(target, id, accepted.draftHash!, changed.poseStamp, options)
    expect(kept.draftHash).toBe(accepted.draftHash)
    expect(kept.polish!.frames.find(f => f.id === id)!.stale).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('B7b · 두 번째 방향이 막히면 첫 방향도 보류하고, 쓰기 실패 뒤에는 남은 방향만 다시 확정한다', async () => {
  test.slow()
  const sample = await tallCopy('B7b 묶음')
  const { fixture, assetId } = sample
  try {
    await directionCopy(sample, 'top-down')
    const input = { root: fixture.library.root, assetId }
    const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }
    const { view } = await poseSession(input, { type: 'create', name: '걷기', request: '', values: { cuts: 8, speed: 760, stride: 0.9, bob: 2, swing: 32 } }, options)
    await poseSession(input, { type: 'confirm', id: view!.id, hash: view!.hash }, options)
    const copy = await openAsset(fixture.library, assetId)
    const stages = []
    for (const name of ['걷기', '걷기-e']) {
      const target = { ...input, stageId: motionStageId(copy.meta.motions[name]) }
      const { stage } = await motionContext(target)
      const settings = await readMotion(stage)
      const cuts = settings.model!.cutIds
      const prepared = await prepareMotionRun({ target, task: { kind: 'stage', polish: { cuts } }, seenDraftHash: null,
        worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } } }, options)
      const plan = prepared.polish!
      await savePolish(stage, recordPolish(null, plan, cuts, plan.raw, plan.shaded, 'codex'))
      stages.push({ target, stage, prepared })
    }
    const [first, last] = stages
    const runs = { assetRuns: async () => [] }
    const review = await prepareMotionRun({ target: last.target, task: { kind: 'check', question: '' },
      seenDraftHash: documentHash(last.prepared.draft!.document),
      worker: { type: 'cli', choice: { tool: 'claude', model: null, account: null, effort: null } } }, options)
    const folder = join(copy.dir, 'runs', 'review-e', 'work')
    await mkdir(folder, { recursive: true })
    expect((await prepareMotionCli(review, folder))?.prompt).toContain('자세 초안을 픽셀로 다듬기')
    const report = JSON.stringify({ requested: true, natural: false, summary: '박자가 빠름',
      issues: [{ kind: 'rhythm', part: '몸통', frame: 1, obvious: true, note: '박자가 빠름' }] })
    await completeMotionCli(review, folder, report, () => {}, report)
    const group = await motionGroup(first.target, runs)
    expect(group.waiting).toEqual(['n'])
    expect(group.ready.map(r => r.dir)).toEqual(['s', 'e'])
    await expect(confirmMotionGroup(first.target, group.hash, true, '', runs)).rejects.toThrow(/오른쪽 방향.*까닭/)
    expect(await first.stage.listVersions()).toEqual([])
    expect(await last.stage.listVersions()).toEqual([])
    const publish = StageStore.prototype.publishVersionInLock
    try {
      StageStore.prototype.publishVersionInLock = async function (version) {
        if (this.stageId === last.target.stageId) throw new Error('쓰기 실패')
        return publish.call(this, version)
      }
      const result = await confirmMotionGroup(first.target, group.hash, true, '리듬 유지', runs)
      expect(result).toEqual({ completed: ['s'], failed: [{ dir: 'e', error: '쓰기 실패' }] })
    } finally {
      StageStore.prototype.publishVersionInLock = publish
    }
    const retry = await motionGroup(first.target, runs)
    expect(retry.ready.map(r => r.dir)).toEqual(['e'])
    await confirmMotionGroup(first.target, retry.hash, true, '리듬 유지', runs)
    expect(await first.stage.listVersions()).toEqual([1])
    const lastVersion = await last.stage.readVersion(1)
    expect(lastVersion.review).toBeTruthy()
    expect(lastVersion.review).not.toBe('skipped')
    expect(lastVersion.confirmNote?.reason).toBe('리듬 유지')
  } finally {
    await fixture.dispose()
  }
})

for (const camera of ['quarter', 'top-down'] as const) {
  test(`B7b · ${camera} · 받은 방향만 화면에서 검토·확정`, async () => {
    test.slow()
    const sample = await tallCopy(`B7b ${camera}`)
    const { fixture, assetId } = sample
    const bin = join(fixture.library.root, '..', 'bin')
    const release = join(bin, 'continue')
    try {
      const source = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(source)
      await writeCharacterSpec(source, { ...spec, defaults: { ...spec.defaults, camera, view: 'top' } })
      if (camera === 'quarter') {
        // Keep one ne cut in progress until the se review starts.
        const cli = join(bin, 'codex')
        const script = await readFile(cli, 'utf8')
        await writeFile(cli, script.replace('#!/bin/sh', `#!/bin/sh
case "$*" in
  *"ne 방향 1번 컷"*) while [ -d "$(dirname "$0")" ] && [ ! -f "$(dirname "$0")/continue" ]; do sleep 0.2; done ;;
esac`))
      }
      await sample.open(async page => {
        page.setDefaultTimeout(60000)
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        const next = page.locator('.ws-next')
        await expect(next).toContainText('자세 만들기', { timeout: 30000 })
        // Add 08 while still at the new motion, before the app reads the pose context.
        await directionCopy(sample, camera)
        await next.click()
        const pose = page.locator('.motion-pose')
        await expect(pose.locator('.mp-cuts article').first()).toBeVisible({ timeout: 30000 })
        const count = await pose.locator('.mp-cuts article').count()
        await pose.getByText('▶ 원래 속도').click()
        await pose.getByRole('button', { name: '확정하고 다듬기 · AI', exact: true }).click()
        const work = page.locator('.motion-polish')
        const group = work.getByRole('region', { name: '검토와 확정' })
        const receive = async (dir: string) => {
          await work.getByRole('button', { name: `${dir} ${count}컷 받기`, exact: true }).click({ timeout: 90000 })
          await expect(work.getByRole('button', { name: '직접 손질' })).toBeVisible({ timeout: 30000 })
          await expect(work.locator('nav button[aria-pressed=true]')).toHaveText(`${dir} · 결과`)
        }
        if (camera === 'quarter') {
          await receive('se')
          await expect(group).toContainText('ne 방향 기다림', { timeout: 30000 })
          await expect(work.locator('nav')).toContainText(/ne · (↻|다듬는 중)/)
          await group.getByRole('button', { name: '검토 요청 · AI', exact: true }).click()
          await writeFile(release, '')
          await expect(group).toContainText('그림 검토', { timeout: 90000 })
        } else {
          await receive('s')
          await work.locator('nav button').filter({ hasText: /^e ·/ }).click()
          await receive('e')
          await expect(group).toContainText('n 방향 기다림', { timeout: 30000 })
          await expect(group).toContainText('걷기 1판 · 걷기-e 1판')
          await expect(group).toContainText('검토 없이 확정')
        }
        await group.locator('button.primary').click()
        await expect(work.locator('header')).toContainText(camera === 'quarter' ? '1판 확정 · 검토함' : '1판 확정 · 검토 안 함', { timeout: 60000 })
        const asset = await openAsset(fixture.library, assetId)
        for (const name of camera === 'quarter' ? ['걷기'] : ['걷기', '걷기-e']) {
          const view = await openMotion({ root: fixture.library.root, assetId, stageId: motionStageId(asset.meta.motions[name]) })
          expect(view.version).toBe(1)
          expect(view.confirmedSame).toBe(true)
        }
        if (camera === 'top-down') expect(asset.meta.motions['걷기-n']).toBeUndefined()
      })
    } finally {
      await fixture.dispose()
    }
  })
}
