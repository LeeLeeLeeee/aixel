import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'

const shot = async (page: import('@playwright/test').Page, name: string): Promise<void> => {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

test('프레임 단계: 시간 막대와 이음새, 캐릭터 위 무대에서 재생·속도·컷 넘기기를 해도 자리가 그대로', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m33b-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    // 이펙트: 네 컷, 반복.
    const { asset } = await createKindAsset({ root: lib.root, name: '푸른 불꽃', request: '불꽃이 번진다', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 4, durationMs: 100, loop: true } } })
    const spark = blankImage(16, 16)
    for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) setPixel(spark, x, y, '#7ab8ff')
    const doc = pixelDocument(16, 16, ['#7ab8ff', '#ffffff'], await asset.blobs.put(encodePng(spark), 'png'))
    const [layer] = doc.layers
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    for (const n of [2, 3, 4]) {
      layer.cels[`f${n}`] = { ...layer.cels.f1, x: n - 1 }
      doc.frames.push({ id: `f${n}`, durationMs: 100 })
    }
    const frames = new StageStore(asset, '04-frames')
    await frames.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await frames.commitVersion('human')

    // 캐릭터: 기준 그림 하나, 동작 「휘두르기」 세 컷.
    const hero = blankImage(16, 16)
    for (let y = 4; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(hero, x, y, '#333344')
    const png = join(temp, 'hero.png')
    await writeFile(png, encodePng(hero))
    const { assetId: heroId } = await importPicture(lib, png, { name: '인형', palette: ['#333344', '#cc3333'] })
    const heroAsset = await openAsset(lib, heroId)
    await new StageStore<PixelDocument>(heroAsset, '04-touch').commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId: heroId }, { name: '휘두르기', description: '휘두릅니다', frameCount: 3, loop: false })
    const base = (await new StageStore<PixelDocument>(heroAsset, '04-touch').latestVersion())!.document
    const first = base.frames[0].id
    const motionDoc: PixelDocument = {
      ...base,
      frames: [{ id: first, durationMs: 120 }, { id: 'm2', durationMs: 120 }, { id: 'm3', durationMs: 160 }],
      layers: base.layers.map((l) => 'cels' in l ? { ...l, cels: { ...l.cels, m2: { ...l.cels[first], x: 1 }, m3: { ...l.cels[first], x: 2 } } } : l)
    }
    await new StageStore<PixelDocument>(heroAsset, stageId).createDraft(motionDoc, 'human')

    await writeClassicSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '푸른 불꽃', exact: true }).click()
      await page.locator('.strip-box[title="프레임"]').click()
      await expect(page.getByRole('region', { name: '시간과 이음새' })).toBeVisible()
      // M34a: 이음새 칸과 그 단추가 1440×900 첫 화면 안에 들어옵니다.
      for (const part of [page.locator('.seam-row'), page.locator('.seam-play')]) {
        const b = await box(part)
        expect(b.y + b.height).toBeLessThanOrEqual(900)
      }
      await shot(page, 'm33b-first-screen')

      // 시간 막대: 컷 번호와 시간, 컷 하나 시간 고치기.
      const card = page.getByRole('region', { name: '시간과 이음새' })
      await expect(card.locator('.time-seg')).toHaveText(['1 · 100', '2 · 100', '3 · 100', '4 · 100'])
      await card.getByLabel('컷 2 시간').fill('200')
      await expect(card.locator('.time-seg').nth(1)).toHaveText('2 · 200')
      await card.getByRole('button', { name: '시간 저장', exact: true }).click()
      await expect(card.getByText('시간 막대 · 4컷 · 500ms · 반복')).toBeVisible()
      await expect(card.getByRole('button', { name: '시간 저장', exact: true })).toBeDisabled()

      // 이음새: 끝 두 컷 → 처음 두 컷.
      await expect(card.getByTestId('seam-order').locator('.chip')).toHaveText(['3', '4', '1', '2'])
      await card.getByRole('button', { name: '겹쳐 보기 끔' }).click()
      await expect(card.getByRole('img', { name: '첫 컷 1' })).toBeVisible()

      await shot(page, 'm33b-frames-card')
      // 무대
      const openStage = card.getByRole('button', { name: '캐릭터 위에서 보기', exact: true })
      const opener = await box(openStage)
      expect(opener.y + opener.height).toBeLessThanOrEqual(900)
      await openStage.click()
      const dialog = page.getByRole('dialog', { name: '캐릭터 위에서 보기' })
      const canvas = dialog.getByTestId('effect-stage-canvas')
      await expect(canvas).toBeVisible()
      await dialog.getByLabel('공격자').selectOption({ label: '인형' })
      await expect(dialog.getByRole('img', { name: '동작 컷 3' })).toBeVisible()
      await expect(dialog.getByTestId('fxs-size')).toHaveText('키 10px · 이펙트 16px (1.6배)')
      await dialog.getByLabel('시작 컷').selectOption('2')

      await page.waitForTimeout(300)
      await shot(page, 'm33b-stage')
      const places = async () => Promise.all([canvas, dialog.locator('.fxs-play'), dialog.locator('.fxs-row'), dialog.getByTestId('fxs-size'), dialog.locator('.fxs-strip')].map(box))
      const before = await places()
      await dialog.getByRole('button', { name: '0.25×', exact: true }).click()
      await expect(dialog.getByText('속도 · 0.25×', { exact: true })).toBeVisible()
      await dialog.getByRole('group', { name: '바닥', exact: true }).getByRole('button', { name: '밝게' }).click()
      await expect(dialog.getByText('바닥 · 밝게', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: '멈춤', exact: true }).click()
      // 멈춘 자리에서 처음으로 돌린 뒤 한 컷씩: 0 → 120ms(동작 컷 2, 시작 컷) → 220ms(이펙트 컷 2).
      await dialog.getByLabel('시간').fill('0')
      await dialog.getByRole('button', { name: '컷 ▶', exact: true }).click()
      await expect(dialog.getByTestId('fxs-where')).toHaveText('동작 컷 2 · 이펙트 컷 1 · 120 / 620ms')
      await dialog.getByRole('button', { name: '컷 ▶', exact: true }).click()
      await expect(dialog.getByTestId('fxs-where')).toHaveText('동작 컷 2 · 이펙트 컷 2 · 220 / 620ms')
      await dialog.getByRole('button', { name: '◀ 컷', exact: true }).click()
      await dialog.getByRole('button', { name: '왼쪽', exact: true }).click()
      await expect(dialog.getByText('보는 쪽 · 왼쪽', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: '3×', exact: true }).click()
      await dialog.getByRole('button', { name: '재생', exact: true }).click()
      await page.waitForTimeout(400)
      // 판 비교: 시간을 고친 작업본과 1판. 비교를 켜고 꺼도 자리 그대로.
      await dialog.getByLabel('견줄 판').selectOption({ label: '1판' })
      await dialog.getByRole('button', { name: '밀어 보기', exact: true }).click()
      await expect(dialog.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'm33b-compare-slide')
      await dialog.getByLabel('투명도').fill('30')
      await expect(dialog.getByRole('button', { name: '겹쳐 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await dialog.getByRole('group', { name: '보기', exact: true }).getByRole('button', { name: '끔', exact: true }).click()
      expect(await places()).toEqual(before)
      await shot(page, 'm33b-stage-left-3x')

      // 고른 값은 preview.json에 남습니다.
      await expect.poll(async () => JSON.parse(await readFile(join(asset.dir, 'preview.json'), 'utf8').catch(() => '{}')))
        .toMatchObject({ attacker: { assetId: heroId, motion: stageId }, startCut: 2, speed: 0.25, facing: 'left', scale: 3 })
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(dialog).toBeHidden()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
