// touchstale: an item's, a prop's or an effect's design screen opens 손질 from its tabs as soon as the design is
// confirmed, without leaving for the library and opening the asset again. No AI runs (게임 크기로 그린 시안을 그대로 확정).
import { expect, test, type Page } from '@playwright/test'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { KindSettings, PropView } from '../../src/shared/kinds'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pythonPath, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const prop = (view: PropView): KindSettings => ({ kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view, light: null, exitFrame: false } })
// The design screen is the same for every view; the prop's three views stand for 탑·옆·쿼터.
const KINDS: { name: string; settings: KindSettings }[] = [
  { name: '방패', settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } },
  { name: '옆 상자', settings: prop('side') },
  { name: '위 상자', settings: prop('top-down') },
  { name: '쿼터 상자', settings: prop('quarter') },
  { name: '불꽃', settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: true } } }
]

/** 게임 크기로 그린 그림. 쿼터뷰의 1×1칸 소품은 높이가 반이다. */
function drawn(height: number): Buffer {
  const image = blankImage(32, height)
  for (let y = height / 4; y < height; y++) for (let x = 6; x < 26; x++) setPixel(image, x, y, y < height / 2 ? '#8a3850' : '#355e76')
  return encodePng(image)
}

const touchRow = async (page: Page) => {
  await page.locator('.ws-task').click()
  return page.getByRole('menu', { name: '단계' }).getByRole('menuitem').filter({ hasText: /^손질/ })
}

test('아이템·소품·이펙트 디자인을 확정하면 다시 열지 않고 손질 탭으로 픽셀 단계를 연다', async () => {
  test.skip(!pythonPath, '픽셀 단계에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W100-kind-touch')
  try {
    const { root } = fixture.library
    const assets = []
    for (const { name, settings } of KINDS) {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: null, settings })
      await appendDesignCandidates({ root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes: drawn(name === '쿼터 상자' ? 16 : 32) }])
      assets.push({ name, asset })
    }
    const ai = await prepareFakeAi(workDir(fixture))
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      for (const { name, asset } of assets) {
        await test.step(name, async () => {
          await button(page, name).click()
          await page.locator('.dw-candidates').getByRole('button', { name: '시안 1', exact: true }).click()
          await expect(await touchRow(page)).toBeDisabled()
          await page.keyboard.press('Escape')
          await button(page, '현재 그림으로 디자인 확정').click()
          await expect.poll(() => new StageStore(asset, '01-design').listVersions()).toEqual([1])
          const touch = await touchRow(page)
          await expect(touch).toBeEnabled()
          await touch.click()
          await expect(page.locator('[data-workspace-design]')).toHaveCount(0)
          await expect(page.getByRole('heading', { name: '픽셀 실행', exact: true })).toBeVisible()
          expect(await ai.styleCalls()).toEqual([])
          await button(page, '라이브러리').click()
        })
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
