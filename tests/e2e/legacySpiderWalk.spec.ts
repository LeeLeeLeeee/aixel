import { toStageScreen } from './stageScreen'
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { blankImage, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { JOINTS, PARTS } from '../../src/core/stages/character'
import { readMotion } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { RIG_STAGE_LABELS } from '../../src/shared/rig'
import { sketchSpider } from '../fixtures/sketchSpider'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('M12 거미 걷기는 관절과 부위 갱신 뒤 같은 컷으로 새 기준을 준비한다', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-legacy-spider-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '거미 걷기 시험')
    const { asset, drawing, fit, motion, picture, touchRef, modelRef } = await sketchSpider(lib)
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const options = { resourceRoot: process.cwd(), pythonPath }
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const run = async (stage: StageStore<PixelDocument>, restart = false) => {
      const prepared = await prepareStageRun({
        target: { ...target, stageId: stage.stageId },
        worker: { type: 'app', job: 'script', name: stage.stageId },
        task: restart ? { kind: 'redo', redo: { kind: 'restart', reason: null } } : { kind: 'stage' },
        seenDraftHash: restart ? documentHash((await stage.readDraft()).document) : null
      }, options)
      const result = await runPixelStage(prepared, await mkdtemp(join(temp, 'rig-')), options)
      await acceptPixelStage(prepared, result, stage.stageId)
      await stage.commitVersion('human')
    }
    // Keep the real 04, but save the old projection for 05 (an opaque box has no separate tracks to bind).
    const box = opaqueBox(picture)!
    const silhouette = blankImage(picture.width, picture.height)
    for (let y = box.top; y <= box.bottom; y++) for (let x = box.left; x <= box.right; x++) setPixel(silhouette, x, y, '#ffffff')
    const skeleton = skeletonFromModel(fit, 'custom', silhouette)
    await joints.createDraft({ ...drawing, layers: [...drawing.layers, {
      id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton
    }] }, 'human')
    await joints.commitVersion('human', [touchRef, modelRef])
    await run(parts)
    const { id: motionId } = await addLibraryMotion(lib, 'spider-walk', motion, true)
    const { stageId } = await createModelMotion(target, { motionId, name: '옛 걷기', picture: 'parts' }, options)
    const motionStage = new StageStore<PixelDocument>(asset, stageId)
    const oldSettings = await readMotion(motionStage)
    const motionFile = join(asset.dir, 'stages', stageId, 'motion.json')
    const saved = [join(joints.dir, 'versions', 'v1.json'), join(parts.dir, 'versions', 'v1.json'), motionFile]
    const before = await Promise.all(saved.map((path) => readFile(path, 'utf8')))

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('table').getByRole('button', { name: '거미', exact: true }).click()
      const openMotions = async (fromRigStage = false) => {
        if (fromRigStage) await page.locator(`button.strip-box[title="${RIG_STAGE_LABELS[PARTS]}"]`).click()
        await page.getByRole('button', { name: '동작', exact: true }).first().click()
      }
      await toStageScreen(page)
      await openMotions()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const pickerNotice = picker.locator('#pick-rig-refresh')
      const poseButton = { name: '자세 확인 열기', exact: true }
      const build = picker.getByRole('button', { name: '이 캐릭터에 만들기' })
      await expect(pickerNotice).toBeVisible()
      await expect(picker.getByRole('button', poseButton)).toBeEnabled()
      await expect(build).toHaveAttribute('aria-describedby', /\bpick-rig-refresh\b/)
      const buildOffset = async () => (await build.boundingBox())!.y - (await picker.boundingBox())!.y
      const offsets = new Map<number, number>()
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await picker.locator('.pick-intro').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
        offsets.set(width, await buildOffset())
      }

      const tab = () => page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /^옛 걷기/ })
      await tab().click()
      const status = page.getByRole('region', { name: '동작 상태' })
      const motionNotice = status.locator('#motion-rig-refresh')
      await expect(motionNotice).toBeVisible()
      await expect(page.getByRole('button', { name: '동작 만들기', exact: true })).toHaveAttribute('aria-describedby', /\bmotion-rig-refresh\b/)
      await status.getByRole('button', poseButton).click()
      await toStageScreen(page, RIG_STAGE_LABELS[JOINTS])
      await expect(page.getByRole('tab', { name: '모형으로 다시 채우기', exact: true })).toBeVisible()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)

      await run(joints, true)
      await openMotions(true)
      await expect(picker).toContainText('관절 바뀜 · 부위 다시 만들기')
      await picker.getByRole('button', poseButton).click()
      await toStageScreen(page, RIG_STAGE_LABELS[PARTS])
      await run(parts, true)
      await openMotions(true)
      await expect(picker.getByRole('list', { name: '준비 상태' })).toContainText('부위 · 2판 확정')
      await expect(pickerNotice).toHaveCount(0)
      await expect(picker.getByRole('button', poseButton)).toHaveCount(0)
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await buildOffset()).toBeCloseTo(offsets.get(width)!, 0)
      }
      await tab().click()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)
      const chooseSource = page.getByRole('button', { name: '새 기준 고르기', exact: true })
      await expect(chooseSource).toBeEnabled()
      await chooseSource.click()
      await expect.poll(async () => (await readMotion(motionStage)).source, { timeout: 90_000 })
        .toEqual(versionRef(asset, (await parts.latestVersion())!))
      await expect(chooseSource).toHaveCount(0)
      const updated = await readMotion(motionStage)
      expect(updated.source).toEqual(versionRef(asset, (await parts.latestVersion())!))
      expect(updated.source).not.toEqual(oldSettings.source)
      expect(updated.model?.cutIds).toEqual(oldSettings.model?.cutIds)
      expect(updated.plan.rows.map(({ durationMs }) => durationMs)).toEqual(oldSettings.plan.rows.map(({ durationMs }) => durationMs))
      await expect(page.getByRole('button', { name: '동작 만들기', exact: true })).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
