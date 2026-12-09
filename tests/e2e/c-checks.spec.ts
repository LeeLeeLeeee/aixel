import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { hashJson } from '../../src/core/hash'
import { createLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { readMotion, readRigMotionChecks, recordMotionReview, recordRigMotionChecks } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { PaintDocument, PaintStageId } from '../../src/shared/paint'
import type { AixelRunsApi } from '../../src/shared/runs'
import type { AixelStagesApi } from '../../src/shared/stages'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const CHARACTER_NAME = '모형 두발'
const PROP_NAME = '가장자리 등불'
const MOTION_NAME = '무게 확인'
const PLAN_PROBLEM = '시험 움직임의 몸 중심이 받칠 발을 벗어납니다.'
const STRIDE = {
  'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20,
  'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15
}

async function createRigCharacter(lib: Library, temp: string) {
  const { asset } = await createCharacter(lib.root, {
    name: CHARACTER_NAME, request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true
  })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const silhouette = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(silhouette, x, y, '#c0602e')
  const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, silhouette), rest: STRIDE }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const pixels = Buffer.from(picture.data)
  const colors = new Set<string>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]) colors.add(`#${pixels.toString('hex', i, i + 3)}`)
  }
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human')
  await touch.commitVersion('human')

  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage(target(MANNEQUIN_STAGE))
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({
    author: 'human', reason: '04 자세', baseHash: documentHash(draft.document),
    changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }]
  })
  await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
  for (const id of ['05-joints', '06-parts']) {
    const prepared = await prepareStageRun({
      target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null
    }, { pythonPath })
    await acceptPixelStage(prepared, await runPixelStage(prepared, join(temp, id)), `r-${id}`)
    await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
  }
  return asset
}

async function createPaintProp(lib: Library) {
  const { asset } = await createKindAsset({
    root: lib.root, name: PROP_NAME, request: '그림 가장자리에 닿은 등불',
    gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      shadow: false, light: null, exitFrame: false
    } }
  })
  const store = (id: PaintStageId) => new StageStore<PaintDocument>(asset, id)
  const refineTarget = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' }
  const sample = blankImage(16, 16)
  for (let y = 3; y < 14; y++) for (let x = 0; x < 8; x++) setPixel(sample, x, y, '#dc8d40')
  const doc = await paintDocumentFromPng(encodePng(sample), asset.blobs, '등불')
  await store('01-design').createDraft(doc, 'human')
  await store('01-design').commitVersion('human')
  await confirmStage(refineTarget, (await openStage(refineTarget)).draft!.documentHash)
  const refined = await store('02-refine').readVersion(1)
  const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: refined.documentHash }
  await store('03-remove-background').createDraft(doc, 'human', { inputs: [input], startedFrom: input })
  const picked = await store('03-remove-background').commitVersion('human')
  const fitSource = { assetId: asset.meta.assetId, stageId: '03-remove-background', version: 1, hash: picked.documentHash }
  await store('04-fit').createDraft({
    ...doc, layout: { kind: 'prop', anchor: [4, 14], collision: { x: 0, y: 3, width: 8, height: 11 }, lightAt: null }
  }, 'human', { inputs: [fitSource], startedFrom: fitSource })
}

test('C 검사 설정 · 그림 가장자리, 부위 검토, 모형 동작', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m19c-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '검사 설정 C 시험')
    await createPaintProp(lib)
    const asset = await createRigCharacter(lib, temp)
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const rigTarget = { ...assetTarget, stageId: '06-parts' }
    const parts = new StageStore<PixelDocument>(asset, rigTarget.stageId)
    const { document: partDoc } = await parts.readVersion(1)
    const layer = partDoc.layers.find((l) => l.kind === 'rig-part')!
    const partId = layer.parts[0].id
    await writeFile(join(parts.dir, 'look.json'), JSON.stringify({
      rigHash: hashJson(layer),
      problems: [{ part: partId, kind: '관절 겹침', pose: 'rest', severity: 'visible', note: '시험용 관절 겹침' }]
    }))

    const motionId = await startMotion(lib, 'humanoid-walk')
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', motionId)).hash })
    const moved = await createModelMotion(assetTarget, { motionId, name: MOTION_NAME }, { pythonPath, resourceRoot: resolve('.') })
    expect(moved.model?.blocks).toEqual([])
    const motion = new StageStore<PixelDocument>(asset, moved.stageId)
    const { source } = await readMotion(motion)
    const doc = { ...partDoc, frames: [partDoc.frames[0]] }
    await motion.createDraft(doc, 'human', { inputs: [source], startedFrom: source })
    await recordRigMotionChecks(motion, doc, source, [{ text: `1번: ${PLAN_PROBLEM}`, check: 'plan', rule: 'weight', notice: true }])
    await recordMotionReview(motion, documentHash(doc), source, 'codex', '시험 검토 완료', [{ top: 1, bottom: 30, areaPercent: 100 }])

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = join(temp, 'bin')
    await mkdir(bin)
    // Keep the rejected IPC requests local even if the AI check starts a run.
    await writeFile(join(bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: [bin, process.env.PATH].join(delimiter) }
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const btn = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const partsStage = page.locator('button.strip-box[title^="06 부위"]')
      const summary = page.locator('.asset-checks > summary')
      const turnOff = async (label: RegExp) => {
        await summary.click()
        const checkbox = page.getByRole('checkbox', { name: label })
        await expect(checkbox).toBeChecked()
        await checkbox.click()
        await expect(checkbox).not.toBeChecked()
        await summary.click()
      }

      await test.step('배경 지우기에서 가장자리 알림을 끄고 크기 맞춤에서는 유지한다', async () => {
        await btn(PROP_NAME).click()
        await page.locator('button.strip-box[title="03 배경 지우기"]').click()
        const edgeRow = page.locator('.check-row').filter({ hasText: '그림 확인' })
        await expect(edgeRow).toBeVisible()
        await expect(btn('그림 확인 이 검사 끄기')).toBeVisible()
        await turnOff(/^그림이 가장자리에 닿음/)
        await expect(edgeRow).toHaveCount(0)
        await expect(page.getByRole('status').filter({ hasText: /꺼 둔 검사 .*그림이 가장자리에 닿음/ })).toBeVisible()

        await page.locator('button.strip-box[title="04 크기 맞춤"]').click()
        await expect(edgeRow).toBeVisible()
        await expect(btn('그림 확인 이 검사 끄기')).toHaveCount(0)
        await summary.click()
        await page.locator('.asset-checks-locked > summary').click()
        await expect(page.getByText('크기 맞춤에서 그림이 가장자리에 닿음', { exact: true })).toBeVisible()
      })

      await test.step('부위 검토를 끄면 지난 지적을 숨기고 검토와 수정 요청을 막는다', async () => {
        await btn('라이브러리').click()
        await btn(CHARACTER_NAME).click()
        await partsStage.click()
        const review = btn(/^부위 검토 요청/)
        await expect(review).toBeEnabled()
        const folded = page.locator('.checks-folded').getByRole('button', { name: '펼치기' })
        if (await folded.isVisible()) await folded.click()
        const lookRow = page.locator('.check-row').filter({ hasText: '다른 모델의 부위 검토' })
        await lookRow.click()
        const retry = btn('이 부위만 다시')
        await expect(retry).toBeVisible()
        await turnOff(/^부위 검토/)
        await expect(review).toBeDisabled()
        await expect(retry).toHaveCount(0)
        await expect(lookRow).toHaveCount(0)
        await expect(btn('다시 검사')).toBeVisible()

        const attempt = await page.evaluate(async ({ target, partId, seenDraftHash }) => {
          const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
          const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const
          const runsBefore = (await aixelRuns.assetRuns(target.root, target.assetId)).length
          const check = await aixelRuns.startRun({ target, worker, seenDraftHash, task: { kind: 'check', question: '검토' } })
          const fix = await aixelRuns.startRun({ target, worker, seenDraftHash, task: { kind: 'stage', rig: { job: 'fix-look', parts: [partId] } } })
          const runsAfter = (await aixelRuns.assetRuns(target.root, target.assetId)).length
          return { check, fix, runsBefore, runsAfter }
        }, { target: rigTarget, partId, seenDraftHash: documentHash(partDoc) })
        expect(attempt.check).toMatchObject({ ok: false, error: '다른 모델의 검토 꺼 둠', run: null })
        expect(attempt.fix).toMatchObject({ ok: false, error: '다른 모델의 검토 꺼 둠', run: null })
        expect(attempt.runsAfter).toBe(attempt.runsBefore)
      })

      await test.step('동작에서 몸 중심 알림을 숨기고 확정한 판에 설정을 남긴다', async () => {
        const openMotion = async () => {
          await btn('동작').click()
          await page.getByRole('navigation', { name: '동작 목록' })
            .getByRole('button', { name: new RegExp(`^${MOTION_NAME}`) }).click()
        }
        const notice = page.locator('.motion-rig-issues').getByText(PLAN_PROBLEM, { exact: false })
        const todoHasNotice = () => page.evaluate(async ({ target, problem }) => {
          const { aixelStages } = globalThis as unknown as { aixelStages: AixelStagesApi }
          return (await aixelStages.characterTodos(target)).rows.some((row) => row.problem.includes(problem))
        }, { target: assetTarget, problem: PLAN_PROBLEM })
        await openMotion()
        await expect(notice).toBeVisible()
        expect(await todoHasNotice()).toBe(true)

        await btn(CHARACTER_NAME).click()
        await partsStage.click()
        await turnOff(/^몸 중심을 받칠 발/)
        await openMotion()
        const confirm = btn('동작 확정')
        await expect(confirm).toBeEnabled()
        await expect(notice).toHaveCount(0)
        expect(await todoHasNotice()).toBe(false)
        await confirm.click()
        await expect.poll(async () => (await motion.latestVersion())?.checksOff).toEqual(['plan.weight'])

        await recordRigMotionChecks(motion, doc, source, [], [{ id: 'plan.weight', label: '몸 중심', level: 'notice' }])
        expect(await readRigMotionChecks(motion, doc, source, ['plan.weight'])).toEqual([])
        expect(await readRigMotionChecks(motion, doc, source, [])).toEqual([
          expect.objectContaining({ check: 'plan', recheck: true, notice: true })
        ])
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
