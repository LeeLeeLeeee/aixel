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
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { RIG_STAGE_LABELS } from '../../src/shared/rig'
import { sketchSpider } from '../fixtures/sketchSpider'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('an existing spider walk guides the user through refreshing joints and parts', async () => {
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
    const motionFile = join(asset.dir, 'stages', stageId, 'motion.json')
    const saved = [join(joints.dir, 'versions', 'v1.json'), join(parts.dir, 'versions', 'v1.json'), motionFile]
    const before = await Promise.all(saved.map((path) => readFile(path, 'utf8')))

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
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
      await openMotions()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const guide = /모형으로 다시 채우기.*부위를 다시 만들고 확정/
      const jointsButton = { name: '관절 단계 열기', exact: true }
      const partsButton = { name: '부위 단계 열기', exact: true }
      const build = picker.getByRole('button', { name: '이 캐릭터에 짓기' })
      await expect(picker.getByText(guide)).toBeVisible()
      await expect(picker.getByRole('button', jointsButton)).toBeVisible()
      await expect(build).toHaveAccessibleDescription(guide)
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
      await expect(status.getByText(guide)).toBeVisible()
      await expect(page.getByRole('button', { name: '계획 승인하고 컷 만들기' })).toHaveAccessibleDescription(guide)
      await status.getByRole('button', jointsButton).click()
      await expect(page.getByRole('tab', { name: '모형으로 다시 채우기', exact: true })).toBeVisible()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)

      await run(joints, true)
      await openMotions(true)
      await picker.getByRole('button', partsButton).click()
      await expect(page.getByRole('heading', { name: RIG_STAGE_LABELS[PARTS], exact: true })).toBeVisible()
      await run(parts, true)
      await openMotions(true)
      await expect(picker.getByRole('list', { name: '준비 상태' })).toContainText('부위 · 2판 확정')
      await expect(picker.getByText(guide)).toHaveCount(0)
      await expect(picker.getByRole('button', partsButton)).toHaveCount(0)
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await buildOffset()).toBeCloseTo(offsets.get(width)!, 0)
      }
      await tab().click()
      await expect(status.getByText(/새 기준 고르기/)).toBeVisible()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)
      await page.getByRole('button', { name: '새 기준 고르기', exact: true }).click()
      await expect(status.getByText(/새 기준 고르기/)).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
