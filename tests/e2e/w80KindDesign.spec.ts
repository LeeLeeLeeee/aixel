import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { KindSettings } from '../../src/shared/kinds'
import type { DesignRedrawView } from '../../src/shared/stages'
import { STYLE_RUN_IPC } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchClassicTaskApp, openPage, pythonPath, shot, workDir } from './w74Tasks'

// W80 묶음 2 · 아이템 · 소품 · 그림 이펙트의 디자인 단계에 캐릭터의 한 시안 흐름(시안 고르기 → 남길 특징 → 이미지 개선 → 픽셀화 →
// 받기)이 붙는다: 목표는 종류의 설정에서 온 글자(바꾸기 없음), 받기는 픽셀화 결과로 시안을 확정하고 픽셀 단계로, 결과 없이
// 확정하면 예전처럼 픽셀 단계로. 재질에는 아직 없다. 이미지 개선은 main process의 fake; 픽셀화는 실제 처리기와 가짜 Codex.

const ITEM: KindSettings = { kind: 'item', item: { size: 32, held: false, madeFor: null } }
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

/**
 * A 개선한 시안 in the asset's blobs as the 이미지 개선 handler leaves it: a small body in 16px cells (6×10), so its item
 * draft has another 긴 변 than the 시안's.
 */
async function improvedPicture(asset: AssetHandle) {
  const original = blankImage(256, 256)
  for (let y = 48; y < 208; y++) for (let x = 80; x < 176; x++) setPixel(original, x, y, y < 96 ? '#c0602e' : '#3a3355')
  const o = await asset.blobs.put(encodePng(original), 'png')
  return { hash: o.hash, ext: 'png' as const, name: '개선한 시안', width: 256, height: 256 }
}

/** Fakes 이미지 개선: each one waits for `release(reply)`. */
async function fakeRedraw(app: ElectronApplication) {
  // The app registers its own style handlers once ready; replacing one before that would stop its registration midway.
  await expect.poll(() => app.evaluate(({ ipcMain }, channel) =>
    (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })._invokeHandlers?.has(channel) ?? true, STYLE_RUN_IPC.cancelPixelize)).toBe(true)
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, () => new Promise((resolve) => {
      ipcMain.once('test:redraw-release', (_e: unknown, reply: unknown) => resolve({ ok: true, value: reply }))
    }))
  }, STYLE_RUN_IPC.redraw)
  return async (reply: object) => {
    await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('test:redraw-release'))).toBe(1)
    await app.evaluate(({ ipcMain }, r) => { ipcMain.emit('test:redraw-release', {}, r) }, reply)
  }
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

/** An item's 긴 변 of one 픽셀화 원본, as the app works it out. */
async function longSide(page: Page, root: string, assetId: string, candidateId: string, source: 'design' | 'improved'): Promise<number | undefined> {
  const r = await page.evaluate(({ target, request }) => window.aixelDesignRedraw.preview(target, request),
    { target: { root, assetId, stageId: '01-design' }, request: { candidateId, source } })
  if (!r.ok) throw new Error(r.error)
  return r.view.targetSize.kind === 'item' ? r.view.targetSize.longSide : undefined
}

async function redrawView(page: Page, root: string, assetId: string): Promise<DesignRedrawView> {
  const r = await page.evaluate((target) => window.aixelDesignRedraw.read(target), { root, assetId, stageId: '01-design' })
  if (!r.ok) throw new Error(r.error)
  return r.view
}

/** The picture the 픽셀 단계 started from. */
async function pixelHash(asset: AssetHandle): Promise<string | undefined> {
  const draft = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft().catch(() => null)
  return draft?.document.layers[0].kind === 'pixel' ? draft.document.layers[0].cels.f1?.image.hash : undefined
}

// K01 아이템: the flow line under the 시안, 게임 크기 미리보기 beside the 시안 with 「캔버스 32×32px · 긴 변 Npx」, 이미지 개선
// locks 확정 and 시안 고르기, 받기; 픽셀화 at the item's target (no 바꾸기), 받기 · 픽셀 단계로 confirms the 시안 with that
// result and runs 픽셀, whose result is that very PNG. Back on 디자인 the flow says 확정함.
test('K01 아이템 · 이미지 개선 받기, 픽셀화 받기와 확정, 픽셀 단계로', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('K01')
  try {
    const lib = fixture.library
    const asset = await kindAsset(lib, '열쇠', ITEM)
    const improved = await improvedPicture(asset)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: { waitMs: 3000 } } })
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const release = await fakeRedraw(app)
      const page = await openPage(app)
      await open(page, '열쇠')
      await expect(flow(page)).toHaveCount(0)
      // 리뷰 4: the 확정 판 list keeps its place when a 시안 is picked (the flow comes under it).
      const versions = await page.locator('.versions').boundingBox()
      await pick(page, 1)
      await expect(flow(page)).toBeVisible()
      expect(await page.locator('.versions').boundingBox()).toEqual(versions)
      await expect(status(page)).toHaveText('시안 1 고름')
      await expect(flow(page).locator('.px-flow-step')).toHaveText([/시안 고르기\s*시안 1/, /남길 특징\s*제안 없음/, /이미지 개선\s*없음/, /픽셀화\s*없음/, /받기\s*대기/])
      const work = page.getByRole('region', { name: '고른 시안 작업' })
      await expect(work.locator('.redraw-col-head').nth(1)).toHaveText(/게임 크기 미리보기\s*캔버스 32×32px · 긴 변 \d+px/, { timeout: 60_000 })
      await expect(pixelCard(page).locator('.px-target')).toHaveText(/목표\s*캔버스 32×32px · 긴 변 \d+px/)
      await pixelCard(page).locator('.px-target button').click()
      const size = page.getByRole('dialog', { name: '크기' })
      await expect(size).toContainText(/긴 변 \d+px/)
      await expect(size.getByLabel('캐릭터 키 (px)')).toHaveCount(0)
      await size.getByRole('button', { name: '취소' }).click()
      await expect(pixelCard(page).getByRole('button', { name: '바꾸기' })).toHaveCount(0)
      await shot(page, 'k01-item-features')

      // 이미지 개선: 확정, 시안 고르기 and a new 시안 request wait.
      await expect(confirmButton(page)).toHaveText('시안 1로 확정')
      await improveCard(page).getByRole('button', { name: '이미지 개선' }).click()
      await expect(status(page)).toHaveText(/^이미지 개선 중 · \d+초$/)
      await expect(confirmButton(page)).toBeDisabled()
      await expect(page.locator('.cand').nth(1)).toBeDisabled()
      await release({ state: 'improved', original: improved })
      await expect(status(page)).toHaveText('이미지 개선 · 받기 전')
      await improveCard(page).getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('개선한 시안 받음')
      // 리뷰 3: the target says the 긴 변 of the 픽셀화 원본 picked now; 시안 and 개선한 시안 differ.
      const candidateId = Object.keys((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0]
      const [designLong, improvedLong] = [await longSide(page, lib.root, asset.meta.assetId, candidateId, 'design'),
        await longSide(page, lib.root, asset.meta.assetId, candidateId, 'improved')]
      expect(designLong).toBeDefined()
      expect(improvedLong).toBeDefined()
      expect(improvedLong).not.toBe(designLong)
      await expect(pixelCard(page).locator('.px-target')).toHaveText(new RegExp(`목표\\s*캔버스 32×32px · 긴 변 ${improvedLong}px`))
      await pixelCard(page).getByRole('group', { name: '픽셀화 원본' }).getByRole('button', { name: /^[✓\s]*시안$/ }).click()
      await expect(pixelCard(page).locator('.px-target')).toHaveText(new RegExp(`목표\\s*캔버스 32×32px · 긴 변 ${designLong}px`))
      await pixelCard(page).getByRole('group', { name: '픽셀화 원본' }).getByRole('button', { name: /개선한 시안/ }).click()

      // 픽셀화 from the 개선한 시안: 초안 → Codex 손질 → 받기 전.
      await expect(pixelCard(page).getByRole('group', { name: '픽셀화 원본' }).getByRole('button', { name: /개선한 시안/ })).toHaveAttribute('aria-pressed', 'true')
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText(/^픽셀화 · (초안 만드는 중|Codex 손질 중) · \d+초$/)
      await expect(confirmButton(page)).toBeDisabled()
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 90_000 })
      await expect(page.getByRole('region', { name: '픽셀화 비교' }).locator('.redraw-compare-labels'))
        .toHaveText(/왼쪽 · 픽셀화 원본\s*오른쪽 · 픽셀화 결과 · 32×32px · 받기 전/)
      await expect(pixelCard(page).locator('.px-target')).toHaveText(/목표\s*캔버스 32×32px · 긴 변 \d+px/)
      await shot(page, 'k01-item-pixelize')

      // 받기 · 픽셀 단계로: the 시안 is confirmed with the result, and 픽셀 starts from that PNG.
      const take = pixelCard(page).getByRole('button', { name: '받기 · 픽셀 단계로' })
      await expect(take).toHaveClass(/btn-primary/)
      await take.click()
      await expect(title(page)).toHaveText('픽셀', { timeout: 60_000 })
      const received = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.received
      expect(received).not.toBeNull()
      expect(received!.targetSize).toMatchObject({ kind: 'item', width: 32, height: 32 })
      // The 픽셀 run starts by itself from the confirmed 판; its result is taken as the stage's own runs are.
      await expect(page.locator('.stage-message')).toContainText('단계 스크립트가 끝났습니다', { timeout: 60_000 })
      await page.locator('.stage-side').getByRole('button', { name: '받기', exact: true }).click()
      await expect.poll(() => pixelHash(asset), { timeout: 30_000 }).toBe(received!.resultHash)

      await page.locator('.strip-box', { hasText: '디자인' }).click()
      await expect(title(page)).toHaveText('디자인')
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*확정함/)
      await expect(page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /픽셀화 결과/ })).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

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

// K03 리뷰 1·2: a 시안 confirmed without a result, then a 픽셀화 결과 taken whose 확정 did not happen (as when it failed):
// 확정 opens again as 「· 픽셀화 결과」 and makes 2판 pinned to that run. Back to 게임 크기 미리보기: 3판 without it.
test('K03 확정한 시안을 받은 픽셀화 결과로, 다시 게임 크기 미리보기로 새 판', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('K03')
  try {
    const lib = fixture.library
    const asset = await kindAsset(lib, '방패', ITEM)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: { waitMs: 500 } } })
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)
      await open(page, '방패')
      await pick(page, 1)
      await confirmButton(page).click()
      await expect(page.locator('.cand').nth(0)).toContainText('1판으로 확정')
      await expect(confirmButton(page)).toBeDisabled()

      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 90_000 })
      const [candidateId, record] = Object.entries((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0]
      const runId = record.pixelization.last!.runId
      // Taken but not confirmed: the state a 받기 leaves when its 확정 fails.
      const taken = await page.evaluate((a) => window.aixelDesignRedraw.act(a.target, { kind: 'decide-pixelization', candidateId: a.candidateId, runId: a.runId, take: true }),
        { target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, candidateId, runId })
      expect(taken.ok).toBe(true)
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*받음/)
      await expect(confirmButton(page)).toHaveText('시안 1로 확정 · 픽셀화 결과')
      await expect(confirmButton(page)).toBeEnabled()
      await confirmButton(page).click()
      await expect(page.locator('.cand').nth(0)).toContainText('2판으로 확정')
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*확정함/)
      expect((await redrawView(page, lib.root, asset.meta.assetId)).confirmed['2']?.runId).toBe(runId)
      await expect(confirmButton(page)).toBeDisabled()

      // 쓸 그림 → 게임 크기 미리보기: 3판 hands no 픽셀화 결과.
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /게임 크기 미리보기/ }).click()
      await expect(confirmButton(page)).toHaveText('시안 1로 확정 · 게임 크기 미리보기')
      await confirmButton(page).click()
      await expect(page.locator('.cand').nth(0)).toContainText('3판으로 확정')
      expect((await redrawView(page, lib.root, asset.meta.assetId)).confirmed['3']).toBeUndefined()
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*받음/)
      await expect(confirmButton(page)).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
