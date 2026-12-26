import { expect, test } from '@playwright/test'
import { renderExportPreviewCut, writeExportBundle } from '../../src/core/exportBundle'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { confirmMotionGroup, motionGroup, reviewMotionGroup } from '../../src/core/stages/motionGroup'
import { poseSession } from '../../src/core/stages/motionPose'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { readPolish, recordPolish, savePolish } from '../../src/core/stages/motionPolishState'
import { fixPolishPalette, keepPolishCut, latestReference, motionContext, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool } from '../../src/core/ai/tools'
import { layerFrameImage } from '../../src/core/ai/view'
import { takeRun } from '../../src/core/aiDraft'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { DIRECTION_WORDS, directionPartsStage, type Direction } from '../../src/shared/rig'
import { documentHash, StageStore } from '../../src/core/stage'
import { completeMotionCli, polishMotion, prepareMotionCli, prepareMotionRun, withMotionAcceptance } from '../../src/core/stages/motionRuns'
import { renderFrame, BODY_KINDS, PREVIEW_KINDS } from '../../src/core/methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel } from '../../src/core/png'
import { rigLayer } from '../../src/core/stages/rigStages'
import { readPinned } from '../../src/core/stages/state'
import { registerByParts } from '../fixtures/partsPick'
import { registerPose } from './stageScreen'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding', 'python')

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
    await registerByParts(input, view!.id, options)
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
    const keys = new KeyRing()
    const frameId = plan.cuts[0].id
    const layerId = Object.keys(plan.allowed).find(id => !plan.cuts[0].rear.includes(plan.info[id].bone) && plan.allowed[id].length)!
    const after = plan.allowed[layerId][0]
    const base = prepared.draft!.document
    const checkPixels = async (doc: PixelDocument) => {
      const image = await layerFrameImage(doc, asset, layerId, frameId)
      expect(pixelAt(image, 0, 0)).toBe(after)
      expect(pixelAt(image, 2, 0)).toBe(after)
    }
    let calls = 0
    const ai = await polishMotion(prepared, {
      folder, runId, keys, signal: new AbortController().signal,
      progress: () => {}, edit: async ({ token }) => {
        calls++
        const key = keys.resolve(token)
        if (key.cuts![0] !== frameId) return
        const draft = await new StageStore<PixelDocument>(asset, key.aiDraft!).readDraft()
        await callTool({ key, isLive: () => keys.isLive(token) }, 'pixel_set_cells', {
          layer: layerId, frame: frameId, baseHash: documentHash(draft.document), reason: '가짜 편집', cells: [{ x: 0, y: 0, before: null, after }]
        })
      }
    })
    expect(calls).toBe(8)
    expect(pixelAt(await layerFrameImage(ai, asset, layerId, frameId), 0, 0)).toBe(after)
    // A hand edit during the run leaves a one-cell hole, requiring an explicit reason.
    const handEdit: CellsChange = {
      type: 'cells', layerId, frameId, cells: [[2, 0], [1, 1], [3, 1], [2, 2]].map(([x, y]) => ({ x, y, before: null, after }))
    }
    await stage.saveEdit({ author: 'human', reason: '손질', baseHash: documentHash(base), changes: [handEdit] })
    const hand = (await stage.readDraft()).document
    expect((await openMotion(target)).polish!.frames.every(f => !f.received)).toBe(true)
    await withMotionAcceptance(prepared, linked => takeRun({
      linked,
      stage, base, ai, ctx: asset, runId, draftHash: documentHash(hand), picks: [], reason: '다듬기'
    }), undefined, runId)
    await stage.undo()
    expect((await stage.readDraft()).document).toEqual(hand)
    expect((await openMotion(target)).polish!.frames.every(f => !f.received)).toBe(true)
    await stage.redo()
    const received = (await stage.readDraft()).document
    await checkPixels(received)
    const accepted = await openMotion(target)
    expect(accepted.polish!.frames.find(f => f.id === frameId)!.hand).toBe(true)
    expect(accepted.producer).toBe('codex')
    expect(accepted.polish!.frames.every(f => f.received && !f.stale)).toBe(true)
    expect(rigLayer((await stage.readDraft()).document)?.skeleton?.groundY).toBe(rigLayer(pinned)!.skeleton!.groundY)
    const checkedCut = accepted.polish!.frames.find(f => f.id === frameId)!
    expect(checkedCut.checks).toMatchObject({ 바닥: 0, 디딤: 0 })
    const support = plan.cuts[0].support[0]
    const shoeIndex = received.layers.findIndex(l => plan.info[l.id]?.bone === support)
    const shoe = received.layers[shoeIndex]
    if (shoe?.kind !== 'pixel') throw new Error('디딘 발 레이어가 없습니다.')
    const shoeY = shoe.cels[frameId].y
    await stage.saveEdit({ author: 'human', reason: '신발 한 칸 올림', baseHash: documentHash(received), changes: [{
      type: 'value', path: ['layers', shoeIndex, 'cels', frameId, 'y'], before: shoeY, after: shoeY - 1
    }] })
    const shiftedCut = (await openMotion(target)).polish!.frames.find(f => f.id === frameId)!
    expect(shiftedCut.checks).toMatchObject({ 바닥: 1, 디딤: 1 })
    await stage.undo()
    const runs = { assetRuns: async () => [] }
    const index = received.layers.findIndex(l => l.id === layerId)
    const layer = received.layers[index]
    if (layer.kind !== 'pixel') throw new Error()
    const cel = layer.cels[frameId]
    const foreign = decodePng(await asset.blobs.get(cel.image))
    setPixel(foreign, -cel.x, -cel.y, '#123456')
    await stage.saveEdit({ author: 'human', reason: '팔레트 밖 색', baseHash: documentHash(received), changes: [{
      type: 'value', path: ['layers', index, 'cels', frameId, 'image'], before: { ...cel.image }, after: { ...await asset.blobs.put(encodePng(foreign), 'png') }
    }] })
    const blocked = await motionGroup(target, runs)
    expect(blocked.ready[0].canConfirm).toBe(false)
    await expect(confirmMotionGroup(target, blocked.hash, true, '무시', runs)).rejects.toThrow('팔레트 밖 색 1칸')
    const fixed = await fixPolishPalette(target, blocked.ready[0].draftHash)
    expect(fixed.polish!.frames.every(f => !f.foreign)).toBe(true)
    await stage.undo()
    await stage.undo()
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
    await expect(confirmMotionGroup(target, group.hash, true, ' ', runs)).rejects.toThrow('까닭')
    const result = await confirmMotionGroup(target, group.hash, true, '손질 유지', runs)
    expect(result).toEqual({ completed: ['ne'], failed: [] })
    const version = await stage.readVersion(1)
    expect(version).toMatchObject({ source: 'model-draft', review: 'skipped', draftHash: documentHash(plan.shaded), poseVersion: settings.model!.version })
    await checkPixels(version.document)
    expect(version.confirmNote).toMatchObject({ reason: '손질 유지', checks: expect.arrayContaining(['빈칸']) })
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
    await registerByParts(input, view!.id, options)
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
      await savePolish(stage, recordPolish(null, plan, cuts, plan.raw, plan.shaded, stages.length ? 'codex' : 'claude'))
      stages.push({ target, stage, prepared })
    }
    const [first, last] = stages
    const runs = { assetRuns: async () => [] }
    const both = await motionGroup(first.target, runs)
    for (const tool of ['claude', 'codex'] as const) {
      const requested: string[] = []
      await reviewMotionGroup(first.target, both.hash, { type: 'cli', choice: { tool, model: null, account: null, effort: null } }, {
        ...runs, start: async request => {
          requested.push(request.target.stageId)
          return { ok: false, error: '가짜 실행', run: null }
        }
      })
      expect(requested).toEqual([tool === 'claude' ? last.target.stageId : first.target.stageId])
    }
    const saved = (await readPolish(last.stage))!
    const plan = last.prepared.polish!
    await savePolish(last.stage, recordPolish(saved, plan, [plan.cuts[0].id], plan.raw, plan.shaded, 'claude'))
    for (const tool of ['codex', 'claude'] as const) {
      await expect(prepareMotionRun({ target: last.target, task: { kind: 'check', question: '' },
        seenDraftHash: documentHash(last.prepared.draft!.document),
        worker: { type: 'cli', choice: { tool, model: null, account: null, effort: null } } }, options)).rejects.toThrow('다른 모델')
    }
    await savePolish(last.stage, saved)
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
    await expect(confirmMotionGroup(first.target, group.hash, true, '', runs)).rejects.toThrow(/방향.*까닭/)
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
      } else {
        const cli = join(bin, 'codex')
        const script = await readFile(cli, 'utf8')
        await writeFile(cli, script.replace('"edits":[]', '"edits":[],"polish":{"mark":true}').replace('#!/bin/sh', `#!/bin/sh
case "$*" in
  *"s 방향 1번 컷"*) if [ ! -f "$(dirname "$0")/continue" ]; then touch "$(dirname "$0")/continue"; exit 1; fi ;;
esac`))
        const reviewer = join(bin, 'claude')
        const reviewScript = await readFile(reviewer, 'utf8')
        const answer = (frame: number | null) => JSON.stringify({ message: JSON.stringify({
          requested: true, natural: false, summary: '시험 검토',
          issues: [{ kind: 'silhouette', part: '전체', frame, obvious: true, note: '실루엣이 어색합니다.' }]
        }) })
        await writeFile(reviewer, reviewScript.replace('#!/bin/sh', `#!/bin/sh
case "$*" in
  *"요청한 동작은"*)
    bin="$(dirname "$0")"
    printf '%s\\n' "$PWD" >> "$bin/review-calls"
    if [ -f .review-once ] && mkdir "$bin/review-failed" 2>/dev/null; then
      FAKE_PLAN='${answer(0)}' exec node "${join(process.cwd(), 'tests/fixtures/fake-cli.mjs')}" "$@"
    fi
    touch .review-once
    FAKE_PLAN='${answer(null)}' exec node "${join(process.cwd(), 'tests/fixtures/fake-cli.mjs')}" "$@"
    ;;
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
        await registerPose(page, { root: fixture.library.root, assetId }, '걷기')
        await pose.getByText('▶ 원래 속도').click()
        await pose.getByRole('button', { name: '다듬기 · AI', exact: true }).click()
        const work = page.locator('.motion-polish')
        const group = work.getByRole('region', { name: '검토와 확정' })
        const receive = async (dir: Direction) => {
          await work.getByRole('button', { name: `${DIRECTION_WORDS[dir]} ${count}컷 받기`, exact: true }).click({ timeout: 90000 })
          await expect(work.getByRole('button', { name: '직접 손질' })).toBeVisible({ timeout: 30000 })
          await expect(work.locator('nav button[aria-pressed=true]')).toHaveText(`${DIRECTION_WORDS[dir]} · 결과`)
        }
        if (camera === 'quarter') {
          await receive('se')
          await expect(work.getByRole('button', { name: '바닥 그림자' })).toHaveCount(0)
          const compare = work.getByRole('slider', { name: '밀어 보기' })
          await compare.focus()
          await compare.press('Home')
          await expect(work.getByAltText('1배 결과')).toHaveCSS('clip-path', 'inset(0px 0px 0px 0%)')
          await compare.press('End')
          await expect(work.getByAltText('1배 결과')).toHaveCSS('clip-path', 'inset(0px 0px 0px 100%)')
          await expect(group).toContainText('오른쪽 위 방향 기다림', { timeout: 30000 })
          await expect(work.locator('nav')).toContainText(/오른쪽 위 · (↻|다듬는 중)/)
          await group.getByRole('button', { name: '검토 요청 · AI', exact: true }).click()
          await writeFile(release, '')
          await expect(group).toContainText('그림 검토', { timeout: 90000 })
        } else {
          const resume = work.getByRole('button', { name: /^이어서 다듬기 · 1컷 · AI$/ })
          await expect(resume).toBeEnabled({ timeout: 90000 })
          await expect(work.getByRole('button', { name: /^다듬기 ·|다시 다듬기/ })).toHaveCount(0)
          await resume.click()
          await receive('s')
          await work.locator('nav button').filter({ hasText: /^오른쪽 ·/ }).click()
          await receive('e')
          await expect(group).toContainText('위쪽(뒷면) 방향 기다림', { timeout: 30000 })
          await expect(group).toContainText('걷기 1판 · 걷기-e 1판')
          await expect(group).toContainText('검토 없이 확정')
          const review = group.getByRole('button', { name: '검토 요청 · AI', exact: true })
          const names = ['걷기', '걷기-e']
          const asset = await openAsset(fixture.library, assetId)
          const readReviews = () => Promise.all(names.map(async name => (await openMotion({
            root: fixture.library.root, assetId, stageId: motionStageId(asset.meta.motions[name])
          })).review))
          const calls = async () => (await readFile(join(bin, 'review-calls'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
          await review.click()
          await expect.poll(async () => (await calls()).length, { timeout: 90000 }).toBe(4)
          await expect.poll(async () => (await readReviews()).filter(Boolean).length, { timeout: 90000 }).toBe(1)
          const before = await readReviews()
          const completed = before.findIndex(Boolean)
          await expect(review).toBeEnabled({ timeout: 90000 })
          await review.click()
          await expect.poll(async () => (await readReviews()).filter(Boolean).length, { timeout: 90000 }).toBe(2)
          const after = await readReviews()
          expect(after[completed]).toEqual(before[completed])
          expect(after[1 - completed]?.issues?.map(issue => issue.frame)).toEqual([null, null])
          const history = await calls()
          expect(history).toHaveLength(5)
          expect(new Set(history.slice(0, 4)).size).toBe(2)
          expect(history.slice(0, 4)).not.toContain(history[4])
        }
        const why = group.getByLabel('확정 까닭')
        await expect(why).toBeVisible({ timeout: 30000 })
        await expect(group.locator('button.primary')).toBeDisabled()
        await why.fill('자세 유지')
        await group.locator('button.primary').click()
        await expect(work.locator('header')).toContainText('1판 확정 · 검토함', { timeout: 60000 })
        const asset = await openAsset(fixture.library, assetId)
        for (const name of camera === 'quarter' ? ['걷기'] : ['걷기', '걷기-e']) {
          const view = await openMotion({ root: fixture.library.root, assetId, stageId: motionStageId(asset.meta.motions[name]) })
          expect(view.version).toBe(1)
          expect(view.confirmedSame).toBe(true)
          if (camera === 'top-down') {
            const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
            const doc = (await stage.readVersion(1)).document
            for (const frame of doc.frames) {
              expect(pixelAt(await renderFrame(doc, asset, frame.id, BODY_KINDS), 0, 0)).toBeTruthy()
            }
          }
        }
        if (camera === 'top-down') {
          expect(asset.meta.motions['걷기-n']).toBeUndefined()
        } else {
          const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions.걷기))
          const draft = await stage.readDraft()
          if (!draft.origin) throw new Error('확정한 동작 작업본의 입력 기록이 필요합니다.')
          const doc = structuredClone(draft.document)
          const frameId = doc.frames[0].id
          const shade = blankImage(doc.width, doc.height)
          const clean = await renderFrame(doc, asset, frameId, PREVIEW_KINDS)
          expect(pixelAt(clean, 0, 0)).toBeNull()
          setPixel(shade, 0, 0, doc.palette[0])
          const legacy = { kind: 'fx' as const, id: 'fx.그림자', name: 'fx.옛 자동 그림자', visible: true,
            cels: { [frameId]: { image: await asset.blobs.put(encodePng(shade), 'png'), x: 0, y: 0, z: 0 } } }
          doc.layers.push(legacy)
          await stage.replaceDraft(doc, 'human', draft.origin, draft)
          const seededHash = documentHash(doc)
          const cut = work.locator('.polish-strip button').first()
          await cut.click()
          await work.getByRole('button', { name: '직접 손질' }).click()
          await expect(page.locator('.ws-next')).toHaveText('다듬기 결과로')
          await expect(page.locator('.ws-timeline')).toBeVisible()
          await expect(page.getByText(legacy.name, { exact: true })).toHaveCount(0)
          await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
          await page.getByRole('menuitem', { name: '이펙트 레이어 더하기' }).click()
          await expect(page.locator('.ws-row', { hasText: 'fx.이펙트' })).toHaveCount(1)
          await expect.poll(async () => documentHash((await stage.readDraft()).document)).not.toBe(seededHash)
          const edited = (await stage.readDraft()).document
          expect(edited.layers).toContainEqual(expect.objectContaining({ kind: 'fx', name: 'fx.이펙트' }))
          expect(edited.layers.find(({ id }) => id === legacy.id)).toEqual(legacy)
          expect(pixelAt(await renderFrame(edited, asset, frameId, PREVIEW_KINDS), 0, 0)).toBeNull()
          await page.locator('.ws-next').click()
          const target = { root: fixture.library.root, assetId, stageId: stage.stageId }
          const frames = (await openMotion(target)).polish!.frames
          const index = frames.findIndex(frame => frame.footLine)
          expect(index).toBeGreaterThanOrEqual(0)
          const selected = frames[index]
          const foot = selected.footLine!
          const picture = await renderFrame(edited, asset, selected.id, PREVIEW_KINDS)
          const dy = picture.data.subarray(0, picture.width * 4).some((value, i) => i % 4 === 3 && value) ? 1 : -1
          const footLabel = (row: number) => {
            const gap = row - foot.ground
            return `발 줄 ${row} · 바닥선 ${foot.ground} · ${gap === 0 ? '차이 없음' : gap < 0 ? '위 ' + -gap + 'px' : '아래 ' + gap + 'px'}`
          }
          const selectedCut = work.locator('.polish-strip button').nth(index)
          await selectedCut.click()
          await expect(work.getByText(footLabel(foot.row), { exact: true })).toBeVisible()
          await work.getByRole('button', { name: '직접 손질' }).click()
          await expect(page.locator('.ws-next')).toHaveText('다듬기 결과로')
          const editItem = async (name: string) => {
            await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
            await page.getByRole('menuitem', { name, exact: true }).click()
          }
          const writeDown = async () => {
            await page.getByRole('button', { name: '컷 전체 끌기' }).focus()
            await page.getByRole('button', { name: '컷 전체 세로 직접 적기' }).click()
            await page.getByRole('spinbutton', { name: '컷 전체 세로 px' }).fill(String(dy))
            await page.keyboard.press('Enter')
          }
          const shift = async () => {
            await editItem('컷 전체 옮기기')
            await writeDown()
            await page.getByRole('region', { name: '컷 전체 옮기기' }).getByRole('button', { name: '옮기기' }).click()
          }
          const expected = blankImage(picture.width, picture.height)
          paste(expected, picture, 0, dy)
          const read = async () => (await stage.readDraft()).document
          const cutButton = (id: string) => page.locator(`.wt-column[data-cut-id=${JSON.stringify(id)}] .wt-cut`)
          const otherCut = frames.find(frame => frame.id !== selected.id)!
          await expect(cutButton(selected.id)).toHaveAttribute('aria-pressed', 'true')
          await editItem('컷 전체 옮기기')
          const abandonedMove = page.getByRole('region', { name: '컷 전체 옮기기' })
          await writeDown()
          await cutButton(otherCut.id).click()
          await expect(cutButton(otherCut.id)).toHaveAttribute('aria-pressed', 'true')
          await expect(abandonedMove).toBeHidden()
          expect(documentHash(await read())).toBe(documentHash(edited))
          await cutButton(selected.id).click()
          await expect(cutButton(selected.id)).toHaveAttribute('aria-pressed', 'true')
          await shift()
          await expect.poll(async () => renderFrame(await read(), asset, selected.id, PREVIEW_KINDS)).toEqual(expected)
          expect((await read()).layers.find(({ id }) => id === legacy.id)).toEqual(legacy)
          await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
          await page.getByRole('menuitem', { name: /^되돌리기/ }).click()
          await expect.poll(async () => documentHash(await read())).toBe(documentHash(edited))
          await expect(page.getByText(/^되돌림: .*컷 전체 옮김$/)).toBeVisible()
          await shift()
          await expect.poll(async () => documentHash(await read())).not.toBe(documentHash(edited))
          await page.locator('.ws-next').click()
          await selectedCut.click()
          await expect(work.getByText(footLabel(foot.row + dy), { exact: true })).toBeVisible()
          const stale = work.locator('.polish-strip button').filter({ hasText: '자세 바뀜' })
          for (let remaining = await stale.count(); remaining > 0; remaining--) {
            await stale.first().click()
            await work.getByRole('button', { name: '그대로 두기', exact: true }).click()
            await expect(stale).toHaveCount(remaining - 1)
          }
          await expect(group).toContainText('걷기 2판')
          const moveReason = group.getByLabel('확정 까닭')
          if (await moveReason.isVisible()) await moveReason.fill('컷 전체 옮김')
          await group.locator('button.primary').click()
          await expect(work.locator('header')).toContainText('2판 확정', { timeout: 30000 })
          const confirmed = (await stage.readVersion(2)).document
          expect(await renderFrame(confirmed, asset, selected.id, PREVIEW_KINDS)).toEqual(expected)
          const written = await writeExportBundle(fixture.library, assetId)
          const sheet = decodePng(await readFile(join(written.dir, '걷기.png')))
          const exported = await renderExportPreviewCut(asset, confirmed, selected.id, true)
          for (let y = 0; y < sheet.height; y++) {
            const start = (y * sheet.width + index * exported.width) * 4
            expect(sheet.data.subarray(start, start + exported.width * 4))
              .toEqual(exported.data.subarray(y * exported.width * 4, (y + 1) * exported.width * 4))
          }
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}
