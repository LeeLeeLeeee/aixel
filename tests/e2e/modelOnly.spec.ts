import { expect, test } from '@playwright/test'
import { actBodyPlan, loadLibraryBodyPlans, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { planIds } from '../../src/core/bodyPlanStore'
import { guideImage, drawPoseFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { PIXEL, TOUCH } from '../../src/core/stages/character'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { createCharacter } from '../../src/core/stages'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { seedTouch } from '../fixtures/rigCharacter'
import { button, lnFixture } from './w74LnFixture'

for (const body of ['humanoid', 'quadruped', 'custom', 'crawler', 'copy']) {
  test(`부위 리그 없이 모형 단계만 더해 맞추고 확정 · ${body}`, async () => {
    const f = await lnFixture('모형만')
    try {
      const lib = f.library
      let id = body === 'copy' ? 'crawler' : body
      if (body === 'custom') {
        id = await startBodyPlan(lib, { plan: { id: 'fish', version: 1 } }, '새 물고기')
        await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      }
      const { asset } = await createCharacter(lib.root, { name: '모형 시험', request: '새 몸', gameId: null })
      const box = blankImage(64, 64)
      for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) setPixel(box, x, y, '#404040')
      const fit = drawPoseFit(id, { azimuth: 270, elevation: 0 }, box)
      if (id === 'crawler') Object.assign(fit, { scale: 38, ground: { x: 32, y: 50 } })
      await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
      const pixel = new StageStore<PixelDocument>(asset, PIXEL)
      await pixel.createDraft((await new StageStore<PixelDocument>(asset, TOUCH).readDraft()).document, 'human')
      await f.run(async (page) => {
        await button(page, '모형 시험').click()
        await page.locator('[data-tab=blocks]').click()
        await page.getByLabel('모형 몸 틀').selectOption(id + '@' + latestBodyPlan(id)!.version)
        if (body === 'copy') {
          await button(page, '이 캐릭터용으로 복사해 고치기').click()
          await expect(button(page, '확정하고 이 캐릭터에 붙이기')).toBeVisible()
          // Going back without 확정 leaves one copy, and the same button opens it again.
          await page.locator('header button').first().click()
          await page.locator('[data-tab=blocks]').click()
          await page.getByLabel('모형 몸 틀').selectOption(id + '@' + latestBodyPlan(id)!.version)
          await button(page, '이 캐릭터용으로 복사해 고치기').click()
          await expect(button(page, '확정하고 이 캐릭터에 붙이기')).toBeVisible()
          expect(await planIds(lib)).toHaveLength(1)
          await button(page, '확정하고 이 캐릭터에 붙이기').click()
        } else {
          await button(page, '모형 단계 더하기').click()
        }
        await button(page, '모형 맞추기').click()
        await button(page, '모형 칸으로').click()
        await button(page, '모형만 확정').click()
        // The window saved the new body in a separate process. Load it before reading its model.
        if (body === 'copy') await loadLibraryBodyPlans(lib)
        await expect.poll(() => new StageStore(asset, MANNEQUIN_STAGE).latestVersion()).toBeTruthy()
        if (id !== 'crawler') return
        await page.locator('[data-tab=new]').click()
        await button(page, '기어가기').click()
        await button(page, '이 동작으로 자세 만들기').click()
        await button(page, /^캔버스 넓히기/).click()
        await button(page, /먼저 한 주기 보기/).click()
        await expect(button(page, /자세 정하고 그리기/)).toBeEnabled()
      })
    } finally { await f.dispose() }
  })
}
