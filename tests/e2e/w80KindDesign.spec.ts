import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { appendDesignCandidates } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { KindSettings } from '../../src/shared/kinds'
import type { DesignRedrawView } from '../../src/shared/stages'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchClassicTaskApp, openPage, pythonPath, shot, workDir } from './w74Tasks'

// W80 묶음 2 · 아이템 · 소품 · 그림 이펙트의 디자인 단계에 캐릭터의 한 시안 흐름(시안 고르기 → 남길 특징 → 이미지 개선 → 픽셀화 →
// 받기)이 붙는다: 목표는 종류의 설정에서 온 글자(바꾸기 없음), 받기는 픽셀화 결과로 시안을 확정하고 픽셀 단계로, 결과 없이
// 확정하면 예전처럼 픽셀 단계로. 재질에는 아직 없다. 픽셀화는 실제 처리기와 가짜 Codex.

const PROP: KindSettings = { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'side', shadow: false, light: null, exitFrame: false } }
const EFFECT: KindSettings = { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: true } }
const MATERIAL: KindSettings = { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }

/** A pixel asset of `settings`' kind with two 시안 from the fixtures. */
async function kindAsset(lib: Library, name: string, settings: KindSettings): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root: lib.root, name, request: `작은 ${name}`, gameId: null, settings })
  await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId: 'design-run', tool: 'codex' },
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId: 'design-run', tool: 'codex' }
  ])
  return asset
}

const improveCard = (page: Page) => page.getByRole('region', { name: '이미지 개선', exact: true })
const pixelCard = (page: Page) => page.getByRole('region', { name: '픽셀화', exact: true })
const flow = (page: Page) => page.getByRole('navigation', { name: '고른 시안 흐름' })
const status = (page: Page) => page.locator('.redraw-status')
const title = (page: Page) => page.locator('.stage-title h1')
const confirmButton = (page: Page) => page.locator('.confirm-card').getByRole('button', { name: /^시안 \d+로 확정/ })

async function open(page: Page, name: string): Promise<void> {
  if (await title(page).count()) await button(page, '라이브러리').click()
  await button(page, name).click()
  await expect(title(page)).toHaveText('디자인')
}

async function pick(page: Page, number: number): Promise<void> {
  await page.locator('.cand').nth(number - 1).click()
  await expect(page.locator('.cand').nth(number - 1)).toHaveAttribute('aria-pressed', 'true')
}

async function redrawView(page: Page, root: string, assetId: string): Promise<DesignRedrawView> {
  const r = await page.evaluate((target) => window.aixelDesignRedraw.read(target), { root, assetId, stageId: '01-design' })
  if (!r.ok) throw new Error(r.error)
  return r.view
}

// K02 소품 and 그림 이펙트: each says its own target (가로×세로 · 바닥선, 프레임 · 첫 컷). 소품: 건너뛰기, 픽셀화, 버리기, then
// 확정 without a result goes on as before. 이펙트: 픽셀화 받기 opens 픽셀. 재질: no flow yet.
test('K02 소품 · 이펙트 목표 글, 버리고 그대로 확정, 재질에는 흐름 없음', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('K02')
  try {
    const lib = fixture.library
    const prop = await kindAsset(lib, '나무 통', PROP)
    const effect = await kindAsset(lib, '불꽃', EFFECT)
    await kindAsset(lib, '돌바닥', MATERIAL)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: { waitMs: 1000 } } })
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)

      // 소품: 건너뛰기 → 픽셀화 from the 시안 → 버리기 → plain 확정.
      await open(page, '나무 통')
      await pick(page, 2)
      await expect(pixelCard(page).locator('.px-target')).toHaveText(/목표\s*\d+×\d+px · 바닥선 맨 아래 줄/)
      await expect(pixelCard(page).getByRole('button', { name: '바꾸기' })).toHaveCount(0)
      await improveCard(page).getByRole('button', { name: '건너뛰기' }).click()
      await expect(status(page)).toHaveText('이미지 개선 건너뜀')
      await expect(pixelCard(page).getByRole('group', { name: '픽셀화 원본' }).getByRole('button', { name: /^[✓\s]*시안$/ })).toHaveAttribute('aria-pressed', 'true')
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 90_000 })
      await shot(page, 'k02-prop-pixelize')
      await pixelCard(page).getByRole('button', { name: '버리기' }).click()
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*대기/)
      await expect(confirmButton(page)).toHaveText('시안 2로 확정')
      await confirmButton(page).click()
      await expect(page.locator('.cand').nth(1)).toContainText('1판으로 확정')
      expect(Object.values((await redrawView(page, lib.root, prop.meta.assetId)).candidates).every(({ pixelization }) => pixelization.received === null)).toBe(true)

      // 이펙트: 프레임 · 첫 컷; 받기 · 픽셀 단계로.
      await open(page, '불꽃')
      await pick(page, 1)
      await expect(pixelCard(page).locator('.px-target')).toHaveText(/목표\s*프레임 32×32px · 첫 컷/)
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 90_000 })
      await pixelCard(page).getByRole('button', { name: '받기 · 픽셀 단계로' }).click()
      await expect(title(page)).toHaveText('픽셀', { timeout: 60_000 })
      const received = Object.values((await redrawView(page, lib.root, effect.meta.assetId)).candidates)[0].pixelization.received
      expect(received?.targetSize).toMatchObject({ kind: 'effect', width: 32, height: 32 })

      // 재질: the 시안 list as before.
      await open(page, '돌바닥')
      await pick(page, 1)
      await expect(flow(page)).toHaveCount(0)
      await expect(pixelCard(page)).toHaveCount(0)
      await expect(page.locator('.stage-main-design')).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
