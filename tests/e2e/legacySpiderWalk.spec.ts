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
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { poseSession } from '../../src/core/stages/motionPose'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { sketchSpider } from '../fixtures/sketchSpider'
import { expectMotion, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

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
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const spider = page.getByRole('table').getByRole('button', { name: '거미', exact: true })
      const leave = () => page.getByRole('button', { name: '라이브러리', exact: true }).click()
      const openWalk = async () => {
        await spider.click()
        await expect(page.locator('.ws-tab, .ws-task').first()).toBeVisible()
        if (await page.locator('.ws-tab[aria-current="step"] .ws-tab-name').textContent() !== '동작') await openStage(page, /^옛 걷기$/)
        await expectMotion(page, '옛 걷기', undefined, { timeline: false })
      }
      await openWalk()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)
      await leave()
      await run(joints, true)
      expect((await joints.latestVersion())?.version).toBe(2)
      expect((await parts.latestVersion())?.version).toBe(1)
      await run(parts, true)
      expect((await parts.latestVersion())?.version).toBe(2)
      await openWalk()
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)
      // W166: the new 기준 is drawn from poses of its own, with the same cuts; the old motion stays as it is.
      const pose = page.getByRole('button', { name: '자세 정하기', exact: true })
      await expect(pose).toBeEnabled()
      await pose.click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('옛 걷기 / 자세', { timeout: 60_000 })
      const rows = oldSettings.plan.rows
      await expect(screen.locator('.mp-cuts article')).toHaveCount(rows.length)
      const { copies: [copy] } = await poseSession(target, { type: 'list' }, options)
      expect(copy.legacyStage).toBe(stageId.replace(/^motion-/, ''))
      const { view } = await poseSession(target, { type: 'open', id: copy.id }, options)
      expect((view!.document as MotionDoc).cuts.map(({ ms }) => ms)).toEqual(rows.map(({ durationMs }) => durationMs))
      expect(await Promise.all(saved.map((path) => readFile(path, 'utf8')))).toEqual(before)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
