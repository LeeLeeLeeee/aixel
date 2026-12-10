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
import { readMotion } from '../../src/core/stages/motions'

test('직접 설계한 네 컷의 높이와 팔 자세를 JSON 없이 고치고 저장한다', async () => {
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
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: ['#14121a', '#c0602e', '#f0c09a'], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const base = new StageStore<PixelDocument>(asset, '06-parts')
    await base.createDraft(doc, 'tool:test')
    await base.commitVersion('human')
    const userData = join(temp, 'user')
    await mkdir(userData)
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
      await page.getByLabel('컷 2 몸 높이').fill('1')
      await page.getByLabel('컷 3 몸 높이').fill('2')
      await page.getByLabel('컷 2 움직일 부위').selectOption('arm_near_up')
      await page.getByLabel('컷 2 부위 각도').fill('30')
      await page.getByLabel('컷 2 움직일 부위').selectOption('neck')
      await page.getByLabel('컷 2 부위 각도').fill('15')
      await page.getByLabel('컷 4 움직일 부위').selectOption('arm_near_up')
      await page.getByLabel('컷 4 부위 각도').fill('60')
      await page.getByRole('button', { name: '계획 저장' }).click()
      await expect(page.getByText('컷 계획을 저장했습니다.')).toBeVisible()
      const stages = await (await import('../../src/core/stages/motions')).findMotions(await openAsset(lib, assetId))
      const plan = (await readMotion(stages[0].stage)).plan.rig!
      expect(plan.poses.map((pose) => pose.move.root?.y ?? 0)).toEqual([0, -1, -2, 0])
      expect(plan.cuts.map((cut) => cut.air ?? false)).toEqual([false, true, true, false])
      expect(plan.poses[1].rot.arm_near_up).toBe(30)
      expect(plan.poses[1].rot.neck).toBe(15)
      expect(plan.poses[3].rot.arm_near_up).toBe(60)
      await page.reload()
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '제자리 점프' }).click()
      await expect(page.getByLabel('컷 2 몸 높이')).toHaveValue('1')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
