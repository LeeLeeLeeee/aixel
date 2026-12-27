import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { encodePng } from '../../src/core/png'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, spiritImage, workDir } from './w74Tasks'
import { openNewAsset } from './newAsset'
import { backToLibrary, lnFixture } from './w74LnFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

test('픽셀화 중 보관함', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const f = await prepareTaskFixture('W277')
  try {
    const { root } = f.library
    const { asset } = await createCharacter(root, { name: '열매', request: '작은 열매', gameId: null, partRig: 'biped', mannequin: false })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    await appendDesignCandidates(target, [{ bytes: encodePng(spiritImage()) }])
    const ai = await prepareFakeAi(workDir(f))
    const app = await launchTaskApp(f.userData, root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '열매').click()
      const next = page.locator('.ws-next')
      await expect(page.locator('.dw-candidates')).toBeVisible()

      await expect(next).toHaveText('시안 1로 확정')
      await next.click()
      await page.getByText('픽셀화', { exact:true }).first().click()
      const top = page.locator('.top-runs')
      const row = page.locator('tr').filter({ hasText: '열매' })
      for (const end of ['실패', '취소', '성공', '종료']) {
        const waitMs = end === '종료' || end === '취소' ? 60000 : 2500
        await ai.setPlan({ style: { pixelize: { waitMs, ...(end === '실패' ? { error: '요청 오류' } : {}) } } })
        if (end === '종료') await button(page, '다시 픽셀화 · AI').click()
        else await next.click()
        await expect(page.locator('.ws-state')).toContainText('격자에 그리는 중', { timeout: 30000 })
        await button(page, '라이브러리').click()
        await expect(top).toContainText('격자에 그리는 중')
        await expect(row).toContainText('격자에 그리는 중')
        await expect(button(page, /작업 중 1/)).toBeVisible()
        if (end === '종료') break
        if (end === '취소') {
          await top.locator('button').click()
          await button(page, '그 화면으로').click()
          await button(page, '그만두기').click()
        } else {
          await expect(top).toContainText('실행 없음', { timeout: 30000 })
          await expect(button(page, /작업 중 0/)).toBeVisible()
          await button(page, '열매').click()
        }
        if (end === '성공') await expect(next).toHaveText('받기 · 손질로')
        else await expect(page.locator('.ws-state')).toContainText(end === '실패' ? '픽셀화하지 못함' : '그만둠', { timeout: 30000 })
      }
    } finally { await app.close() }
    const reopened = await launchTaskApp(f.userData, root, ai.env)
    try {
      const page = await openPage(reopened)
      await expect(page.locator('.top-runs')).toContainText('실행 없음')
      await expect(button(page, /작업 중 0/)).toBeVisible()
    } finally { await reopened.close() }
  } finally { await f.dispose() }
})

test('새 에셋의 마지막 시안 수', async () => {
  const f = await lnFixture('W277 count')
  try {
    const file = join(f.dir, 'fresh.png')
    await writeFile(file, encodePng(spiritImage()))
    await f.ai.setPlan({ designFiles: [file] })
    await f.run(async (page) => {
      await openNewAsset(page)
      const count = page.getByLabel('시안 수', { exact:true })
      await expect(count).toHaveValue('3')
      await count.selectOption('1')
      await page.locator('#new-request').fill('보라 망토 여행자')
      await page.locator('.new-bar-go').click()
      await expect(page.locator('.dw-candidates')).toBeVisible()
      await expect(page.locator('.ws-next')).toHaveText('시안 1로 확정')
      await backToLibrary(page)
      await openNewAsset(page)
      await expect(count).toHaveValue('1')
    })
  } finally { await f.dispose() }
})
