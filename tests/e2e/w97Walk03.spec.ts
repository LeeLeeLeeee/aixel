import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { StageStore } from '../../src/core/stage'
import { lnFixture } from './w74LnFixture'
import { BLUE, button, cellOf, pictureTools, pixelReady, pythonPath, spirit, touchSplit, touchWorkspace } from './w74Tasks'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const shot = (page: Page, name: string) => {
  const file = '03-' + name + '.png'
  const dir = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
}

test('W97 03 픽셀을 직접 고치고 손질 확정', async () => {
  test.skip(!pythonPath, '픽셀 정리 스크립트에 Python 필요')
  test.setTimeout(150_000)
  const fixture = await lnFixture('W97 03 손질')
  try {
    const { asset } = await spirit(fixture.library.root, '등불지기 토리')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const callsFile = join(fixture.dir, 'cleanup.jsonl')
    await writeFile(callsFile, '')
    await fixture.ai.setPlan({ cleanup: { mode: 'ok', callsFile } })

    await fixture.run(async (page) => {
      const control = (name: string | RegExp) => button(page, name)
      const compare = (name: string) => pictureTools(page).getByRole('button', { name, exact: true })
      const choices = page.getByRole('region', { name: '정리 선택과 AI 추천' })
      const status = choices.getByRole('status').first()
      await control('등불지기 토리').click()

      await test.step('「손질」 → 「밀어 보기」, 「겹쳐 보기」, 「나란히」', async () => {
        await pixelReady(page)
        await compare('밀어 보기').click()
        await expect(page.locator('.dw-touch-canvas .pic-line')).toBeVisible()
        await compare('겹쳐 보기').click()
        await expect(page.locator('.dw-touch-canvas .pic-layer').nth(1)).toHaveCSS('opacity', '0.6')
        await touchSplit(page)
        await expect(page.locator('.dw-touch-canvas .pic-half')).toHaveCount(2)
        await control(/^떨어진 점 2개/).click()
        await page.getByRole('group', { name: '떨어진 점 후보' }).getByRole('button', { name: '후보 1', exact: true }).click()
        await expect(page.locator('.pic-cell-marks').first()).toBeVisible()
        await shot(page, '01-픽셀-비교')
      })

      await test.step('「AI 추천 보내기」 → 「AI 추천 적용」', async () => {
        await choices.locator('summary', { hasText: 'AI 추천 받기' }).click()
        await choices.getByLabel('추천 범위').selectOption({ label: '떨어진 점 · 2개' })
        await control('AI 추천 보내기').click()
        await expect(control('AI 추천 적용')).toBeEnabled({ timeout: 60_000 })
        await expect(status).toHaveText('0개 후보 고침 · 바뀐 픽셀 0개')
        await control('AI 추천 적용').click()
        await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')
        await shot(page, '02-추천-적용')
      })

      const editedCell = async (document: PixelDocument) => {
        const layer = document.layers.find((row) => row.name === '새 레이어')
        if (!layer) return null
        const grid = await layerGrid(document, { blobs: asset.blobs }, layer, document.frames[0].id)
        return grid.cells[23 * document.width + 23]
      }
      await test.step('「직접 칠하기」, 편집기의 「레이어 더하기」', async () => {
        await compare('끔').click()
        await touchWorkspace(page).getByRole('button', { name: '직접 칠하기', exact: true }).click()
        await expect(control('픽셀 손질로 돌아가기')).toBeVisible()
        await control('편집').click()
        await page.getByRole('menuitem', { name: '레이어 더하기', exact: true }).click()
        const row = page.getByRole('rowheader', { name: /^새 레이어 ·/ })
        await expect(row).toBeVisible()
        const canvas = page.locator('.ed-hit')
        await expect(canvas).toBeVisible()
        const box = (await canvas.boundingBox())!
        const position = { x: box.x + 23.5 * box.width / 48, y: box.y + 23.5 * box.height / 48 }
        await control('연필').click()
        await page.mouse.move(position.x, position.y)
        await page.keyboard.press('p')
        await page.getByRole('group', { name: '마우스 옆 팔레트' }).getByRole('button', { name: new RegExp(BLUE, 'i') }).click()
        await page.mouse.click(position.x, position.y)
        await expect.poll(async () => editedCell((await touch.readDraft()).document)).toBe(BLUE)
        await row.getByRole('button', { name: '새 레이어 · 보임', exact: true }).click()
        await expect(row.getByRole('button', { name: '새 레이어 · 숨김', exact: true })).toBeVisible()
        await row.getByRole('button', { name: '새 레이어 · 숨김', exact: true }).click()
        await expect(row.getByRole('button', { name: '새 레이어 · 보임', exact: true })).toBeVisible()
        const edit = async (name: string) => {
          await control('편집').click()
          await page.getByRole('menuitem', { name, exact: true }).click()
        }
        await edit('고른 레이어 뒤로')
        await expect.poll(async () => (await touch.readDraft()).document.layers[0].name).toBe('새 레이어')
        await edit('고른 레이어 앞으로')
        await expect.poll(async () => (await touch.readDraft()).document.layers.at(-1)?.name).toBe('새 레이어')
        await edit('고른 레이어 보기 투명도')
        const dialog = page.getByRole('dialog', { name: '레이어 보기 투명도' })
        const opacity = dialog.getByRole('slider', { name: '보기 투명도' })
        await expect(opacity).toHaveValue('100')
        await opacity.press('Home')
        await opacity.press('PageUp')
        await expect(opacity).toHaveValue('10')
        await shot(page, '03-직접-칠한-레이어')
        await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      })

      await test.step('「픽셀 손질 확정」', async () => {
        await control('픽셀 손질로 돌아가기').click()
        await control('픽셀 손질 확정').click()
        await expect.poll(async () => (await touch.latestVersion())?.version).toBe(1)
        const { document } = (await touch.latestVersion())!
        expect(await cellOf(asset, document, 3, 3)).toBeNull()
        expect(await cellOf(asset, document, 6, 6)).toBeNull()
        expect(await editedCell(document)).toBe(BLUE)
        await expect(page.locator('.dw-touch-canvas img').first()).toBeVisible()
        await shot(page, '04-손질-확정')
      })
    })
  } finally {
    await fixture.dispose()
  }
})
