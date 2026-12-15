import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { findMotions, readMotion, saveMotionPlan } from '../../src/core/stages/motions'
import { MOTIONS_IPC } from '../../src/shared/motions'
import { pauseIpc } from './taskFixture'

test('네 컷의 높이와 각도를 다시 읽고, 반복 이음새에서 막힌 까닭을 확인한다', async () => {
  const pythonPath = process.env.AIXEL_TEST_PYTHON
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m29-motion-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const sample = blankImage(6, 6)
    setPixel(sample, 2, 2, '#f0c09a')
    await writeFile(png, encodePng(sample))
    const { assetId } = await importPicture(lib, png, { name: '생쥐', palette: ['#14121a', '#c0602e', '#f0c09a'] })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'biped' }))
    const asset = await openAsset(lib, assetId)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const { layer } = await readRigFolder({
      rig: {
        version: 1, char: 'test', body: 'biped', canvas: [6, 6], ground_y: 5, height: 6,
        bones: [
          { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
          { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
          { name: 'arm_near_up', parent: 'neck', pivot: [2, 2], radius: 1, part: 'arm_near_up' }
        ], ik: {}, slots: [
          { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
          { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
        ], tips: { neck: [2, 0] }, rest: null, thickness: { arm_near_up: 1 }, edits: [],
        symbols: { '.': null, '1': '#14121a', '2': '#c0602e', '3': '#f0c09a' }, base: 'base.png'
      }, parts: {
        torso: { at: [1, 0], rows: ['22', '11', '11', '11', '11', '1.'] },
        arm_near_up: { at: [2, 2], rows: ['3', '3'] }
      }
    }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const torsoShape = layer.shapes.find(({ partId }) => partId === 'torso')!
    layer.shapes.push({ ...torsoShape, id: 'torso-folded', name: '접은 몸통' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: ['#14121a', '#c0602e', '#f0c09a'], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const base = new StageStore<PixelDocument>(asset, '06-parts')
    await base.createDraft(doc, 'tool:test')
    await base.commitVersion('human')
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await page.getByLabel('새 동작 이름').fill('제자리 점프')
      await page.getByLabel('어떻게 움직이나요?').fill('뛰고 내려옵니다')
      await page.getByRole('button', { name: '계획 작성' }).click()
      for (let i = 1; i <= 4; i++) await page.getByLabel(`컷 ${i} 자세`).fill(`점프 ${i}`)
      const firstBone = page.getByLabel('컷 1 움직일 부위')
      const firstAttach = page.getByLabel('컷 1 붙이기')
      const nextAttach = page.getByLabel('컷 2 붙이기')
      const upDown = page.getByLabel('컷 1 위아래 이동')
      await firstBone.selectOption('neck')
      await expect(firstBone.locator('option:checked')).toHaveText('목')
      await expect(upDown).toBeEnabled()
      await expect(firstAttach.locator('option', { hasText: '접은 몸통' })).toHaveCount(1)
      const attachPositions = () => Promise.all([firstAttach, nextAttach].map((field) => field.evaluate((el: HTMLElement) => el.offsetTop)))
      const fields = await attachPositions()
      await firstAttach.selectOption('hide')
      await firstBone.selectOption('root')
      await expect(upDown).toBeDisabled()
      await expect(firstAttach).toHaveValue('hide')
      expect(await attachPositions()).toEqual(fields)
      await firstBone.selectOption('neck')
      await page.getByLabel('컷 2 몸 높이').fill('1')
      await page.getByLabel('컷 3 몸 높이').fill('2')
      await page.getByLabel('컷 2 움직일 부위').selectOption('arm_near_up')
      await page.getByLabel('컷 2 부위 각도').fill('30')
      await page.getByLabel('컷 2 움직일 부위').selectOption('neck')
      await page.getByLabel('컷 2 부위 각도').fill('15')
      await nextAttach.selectOption({ label: '접은 몸통' })
      await page.getByLabel('컷 4 움직일 부위').selectOption('arm_near_up')
      await page.getByLabel('컷 4 부위 각도').fill('60')
      await page.getByRole('button', { name: '계획 저장' }).click()
      await expect(page.getByText('컷 계획을 저장했습니다.')).toBeVisible()
      const [{ stage }] = await findMotions(await openAsset(lib, assetId))
      const { plan: savedPlan } = await readMotion(stage)
      const plan = savedPlan.rig!
      expect(plan.poses.map((pose) => pose.move.root?.y ?? 0)).toEqual([0, -1, -2, 0])
      expect(plan.cuts.map((cut) => cut.air ?? false)).toEqual([false, true, true, false])
      expect(plan.poses[1].rot.arm_near_up).toBe(30)
      expect(plan.poses[1].rot.neck).toBe(15)
      expect(plan.poses[3].rot.arm_near_up).toBe(60)
      expect(plan.poses[0].attach).toEqual({ torso: null })
      expect(plan.poses[1].attach).toEqual({ torso: 'torso-folded' })
      plan.poses[0].attach = { neck: null }
      plan.poses[1].attach = { neck: 'torso-folded' }
      await saveMotionPlan({ root: lib.root, assetId, stageId: stage.stageId }, savedPlan)
      await page.reload()
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const bones = await pauseIpc(app, MOTIONS_IPC.rigPlanBones, { error: '뼈와 부위 읽기 실패 시험' })
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '제자리 점프' }).click()
      await bones.wait()
      await bones.resume()
      await expect(page.getByText('뼈와 부위를 읽지 못했습니다')).toBeVisible()
      await page.getByRole('button', { name: '다시 읽기', exact: true }).click()
      await expect(page.getByLabel('컷 2 몸 높이')).toHaveValue('1')
      await firstBone.selectOption('neck')
      await expect(firstAttach).toHaveValue('hide')
      await firstBone.selectOption('root')
      await expect(firstAttach).toHaveValue('hide')
      await firstAttach.selectOption('default')
      const part = page.getByLabel('컷 2 움직일 부위')
      await part.selectOption('neck')
      await expect(page.getByLabel('컷 2 부위 각도')).toHaveValue('15')
      await expect(nextAttach).toHaveValue('shape-torso-folded')
      await nextAttach.selectOption('default')
      await part.selectOption('arm_near_up')
      await expect(page.getByLabel('컷 2 부위 각도')).toHaveValue('30')
      await expect.soft(page.getByLabel('컷 4 움직일 부위')).toHaveValue('arm_near_up', { timeout: 1200 })
      await expect.soft(page.getByLabel('컷 4 부위 각도')).toHaveValue('60', { timeout: 1200 })
      await page.getByRole('button', { name: '계획 저장' }).click()
      await expect.poll(async () => (await readMotion(stage)).plan.rig!.poses.slice(0, 2).map(({ attach }) => attach)).toEqual([{}, {}])

      const approve = page.getByRole('button', { name: '동작 만들기' })
      const todos = page.getByRole('region', { name: '할 일' })
      const runStatus = page.getByRole('region', { name: '동작 상태' }).getByRole('status')
      const cause = '동작 계획 검사에서 막혔습니다. 4번이 1번과 같음. 반복하면 같은 그림이 두 번 나와 멈칫함'
      const hint = '바꾼 각도가 작아 그림이 같습니다. 더 크게 돌려 주세요'
      await page.getByLabel('컷 4 움직일 부위').selectOption('arm_near_up')
      await page.getByLabel('컷 4 부위 각도').fill('0')
      await approve.click()
      await expect(todos.getByText(cause, { exact: true })).toBeVisible()
      await expect.soft(runStatus.getByText(cause, { exact: true })).toBeVisible({ timeout: 1200 })
      await page.getByLabel('컷 4 부위 각도').fill('10')
      await approve.click()
      await expect.soft(todos.getByText(`${cause}. ${hint}`, { exact: true })).toBeVisible()
      await expect.soft(runStatus.getByText(`${cause}. ${hint}`, { exact: true })).toBeVisible({ timeout: 1200 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
