import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { confirmTestStage, seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

async function character(lib: Library, name: string, head: number): Promise<void> {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig: 'biped', mannequin: true })
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  // The step map is for a character that has its 02.
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await seedTouch(asset, image)
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  const store = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const doc = (await store.readDraft()).document
  const { body } = mannequinLayer(doc)!.layer.mannequin
  await store.applyEdit({ author: 'human', reason: '체형', baseHash: documentHash(doc), changes: mannequinChanges(doc, [{ path: ['body', 'head'], before: body.head ?? null, after: head }]) })
  await confirmTestStage(target)
}

const pixels = (page: Page, motion: string) => page.locator(`[data-motion="${motion}"] .mb-row canvas`).first()
  .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())

test('고친 자세를 내 동작으로 저장하고, 비율이 다른 캐릭터의 「+ 동작」에서 시트를 보고 골라 쓴다', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motionreuse-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '동작 재사용 시험')
    await character(lib, '큰머리', 0.2)
    await character(lib, '작은머리', 0.125)
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 760 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const picker = page.getByLabel('동작 고르기')
      const pose = page.locator('.motion-pose')
      const openCharacter = async (name: string): Promise<void> => {
        await button(name).first().click()
        await page.locator('.ws-map [data-tab=new]').click()
        await expect(picker.locator('[data-motion="template:humanoid-walk"]')).toHaveAttribute('data-open', 'true')
      }

      await openCharacter('큰머리')
      await expect(picker.locator('[data-motion="template:humanoid-walk"] .mb-row canvas').first()).toBeVisible()
      await expect(picker.locator('.mb-strip canvas').first()).toBeVisible()
      await picker.getByRole('button', { name: '이 동작으로 자세 만들기' }).click()
      await expect(pose.locator('header')).toContainText('걷기 / 자세')
      await pose.getByText('좌우 대칭 ▾').click()
      await pose.getByRole('button', { name: '좌우 뒤집기' }).click()
      await expect(pose.getByRole('button', { name: '되돌리기', exact: true })).toBeEnabled()
      await pose.getByRole('button', { name: '내 동작으로 저장' }).click()
      await page.getByLabel('동작 이름').fill('절뚝 걷기')
      await page.getByLabel('동작 이름').press('Enter')
      await expect(pose.getByRole('status')).toContainText('내 동작 「절뚝 걷기」 저장')
      await pose.getByRole('button', { name: '‹ 동작' }).click()

      const mine = picker.getByRole('region', { name: '내 동작' })
      const saved = mine.getByRole('button', { name: '절뚝 걷기', exact: true })
      await saved.click()
      const key = (await mine.getByRole('article', { name: '절뚝 걷기' }).getAttribute('data-motion'))!
      await expect(picker.locator(`[data-motion="${key}"] .mb-row canvas`).first()).toBeVisible()
      const big = await pixels(page, key)
      await button('라이브러리').first().click()

      await openCharacter('작은머리')
      await saved.click()
      await expect(picker.locator(`[data-motion="${key}"] .mb-row canvas`).first()).toBeVisible()
      expect(await pixels(page, key)).not.toBe(big)
      for (const [width, height] of [[1440, 900], [1280, 760]]) {
        await page.setViewportSize({ width, height })
        await page.screenshot({ path: info.outputPath(`pick-${width}.png`) })
      }
      await picker.getByRole('button', { name: '이 동작으로 자세 만들기' }).click()
      await expect(pose.locator('header')).toContainText('절뚝 걷기 / 자세')

      // 관리 화면: 쓰는 캐릭터를 말하고 지운 뒤에도 그 캐릭터의 사본은 남는다.
      await pose.getByRole('button', { name: '‹ 동작' }).click()
      await button('라이브러리').first().click()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await button('동작 관리').click()
      const id = key.replace('library:', '')
      await page.locator(`[data-motion="${id}"] .mb-pick`).click()
      let said = ''
      page.once('dialog', (dialog) => { said = dialog.message(); void dialog.accept() })
      await button('지우기').click()
      await expect(page.locator(`[data-motion="${id}"]`)).toHaveCount(0)
      expect(said).toContain('작은머리 · 절뚝 걷기')
      const owned = page.getByRole('region', { name: '캐릭터 동작' }).getByRole('article', { name: '절뚝 걷기' })
      await owned.locator('.mb-pick').click()
      await expect(owned.getByRole('button', { name: '지우기' })).toBeDisabled()
      await expect(owned).toContainText('작은머리에서 쓰는 동작은 지울 수 없습니다.')
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
