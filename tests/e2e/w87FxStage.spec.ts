import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { openAsset } from '../../src/core/asset'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { readPreview } from '../../src/core/effectPreview'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { layeredEffect, magicCircle } from '../fixtures/layeredEffects'
import { pauseClock } from './pausedClock'

const FX = '푸른 불꽃'
const SIZE = 32
const BLUE = '#4668d8', TEAL = '#268a9a', WHITE = '#ffffff'

/** Six cuts: a flame column that grows from the ground and dies down. */
function flame(height: number) {
  const image = blankImage(SIZE, SIZE)
  for (let y = 0; y < height; y++) {
    const half = Math.max(1, Math.round((height - y) / 2))
    for (let x = 16 - half; x < 16 + half; x++) setPixel(image, x, SIZE - 1 - y, x === 16 - half || x === 15 + half ? TEAL : BLUE)
  }
  return image
}

async function library(temp: string) {
  registerBuiltinMethods()
  const root = join(temp, 'library')
  const lib = await createLibrary(root, '바닥과 비교 시험')
  const { asset } = await createKindAsset({ root, name: FX, request: '불꽃이 번진다', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: SIZE, frameHeight: SIZE, frameCount: 6, durationMs: 100, loop: true } } })
  const first = new StageStore<PixelDocument>(asset, '02-pixel')
  await first.createDraft(pixelDocument(SIZE, SIZE, [BLUE, TEAL, WHITE], await asset.blobs.put(encodePng(flame(8)), 'png')), 'human')
  await first.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
  await prepareEffectWorkspace(target)
  const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
  const file = await frames.readDraft()
  const draft = file.document
  const images = await Promise.all([8, 12, 16, 12, 8, 4].map(async (height) => asset.blobs.put(encodePng(flame(height)), 'png')))
  await frames.replaceDraft({ ...draft, layers: draft.layers.map((layer) => layer.kind === 'pixel' ? { ...layer,
    cels: Object.fromEntries(draft.frames.map(({ id }, i) => [id, { image: images[i], x: 0, y: 0, z: 0 }])) } : layer) }, 'human', file.origin!, file)
  const { version } = await frames.commitVersion('human')

  const hero = blankImage(16, 24)
  for (let y = 2; y < 24; y++) for (let x = 4; x < 12; x++) setPixel(hero, x, y, y < 9 ? '#8a80a8' : '#333344')
  const png = join(temp, 'hero.png')
  await writeFile(png, encodePng(hero))
  const { assetId: heroId } = await importPicture(lib, png, { name: '작은 기사', palette: ['#333344', '#8a80a8'] })
  const heroAsset = await openAsset(lib, heroId)
  const touch = new StageStore<PixelDocument>(heroAsset, '04-touch')
  await touch.commitVersion('human')
  const { stageId: swing } = await createMotion({ root, assetId: heroId }, { name: '휘두르기', description: '휘두릅니다', frameCount: 2, loop: false })
  const base = (await touch.latestVersion())!.document
  await new StageStore<PixelDocument>(heroAsset, swing).createDraft({ ...base, frames: [...base.frames, { id: 'm2', durationMs: 100 }],
    layers: base.layers.map((layer) => 'cels' in layer ? { ...layer, cels: { ...layer.cels, m2: { ...layer.cels[base.frames[0].id], x: 1 } } } : layer) }, 'human')

  const tiles: string[] = []
  for (const [name, color] of [['풀밭', '#2f8f4f'], ['돌길', '#808890']] as const) {
    const { asset: tileset } = await createKindAsset({ root, name, request: name, gameId: null, settings: { kind: 'tileset', tileset: {
      tileSize: 16, view: 'top-down', layout: 47, upper: { source: 'words', description: name }, lower: { source: 'words', description: '물' } } } })
    const tile = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(tile, x, y, color)
    await new StageStore<PixelDocument>(tileset, '05-tileset').createDraft(
      pixelDocument(16, 16, [color], await tileset.blobs.put(encodePng(tile), 'png')), 'human', { inputs: [], startedFrom: null })
    tiles.push(tileset.meta.assetId)
  }
  return { root, assetId: asset.meta.assetId, target, frames, version, grass: tiles[0], stone: tiles[1] }
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

// W87 (옛 m33bStage 「캐릭터 위에서 보기」 무대): 바닥 밝게 · 어둡게 · 타일셋, 멈춘 채 한 컷씩, 가장 최근 확정 판과 밀어 보기 · 겹쳐 보기.
test('W87: 프레임 이펙트에서 바닥을 바꾸고 한 컷씩 넘기며 이전 판과 비교한다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w87-fx-stage-'))
  try {
    const fx = await library(temp)
    const user = join(temp, 'user')
    await mkdir(user)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: fx.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      const button = (label: string) => page.getByRole('button', { name: label, exact: true })
      const heads = page.locator('.wt-cut')
      const state = page.locator('.ws-state')
      const floorRow = page.locator('[data-row-id="floor"]')
      const floor = (label: string) => floorRow.getByRole('group', { name: '바닥' }).getByRole('button', { name: label, exact: true })
      const open = async () => {
        await button(FX).click()
        await expect(heads).toHaveCount(6)
        await expect(page.locator('.ed-hit')).toBeVisible()
      }
      const places = () => page.evaluate(() => Object.fromEntries(['.ws-canvas', '.ws-timeline', '.wt-play', '.wt-prev', '.wt-next', '.wt-speed', '.wt-repeat',
        '.wt-end', '.fx-slot', ':is(.fx-prior-select, .fx-prior-status)', '.ws-state', '.ws-next', '[data-row-id="floor"] .fx-choice'].map((selector) => {
        const control = document.querySelector(selector)!
        const { x, y, width, height } = control.getBoundingClientRect()
        // Measure the floor choice in the scroll area's coordinates.
        return [selector, [x, y + (control.closest('.ws-row')?.closest('.ws-rows')?.scrollTop ?? 0), width, height]]
      })))
      /** The canvas's colour at a picture cell, or at a window point given from the canvas's top left. */
      const colorAt = async (at: { cell?: [number, number]; point?: [number, number] }) => {
        const { data, width } = PNG.sync.read(await page.screenshot({ scale: 'css' }))
        const { x, y } = await page.evaluate(({ cell, point }) => {
          const from = document.querySelector(cell ? '.ed-art, .fx-preview-art' : '.ws-canvas')!.getBoundingClientRect()
          return cell ? { x: from.x + from.width * (cell[0] + 0.5) / 32, y: from.y + from.height * (cell[1] + 0.5) / 32 } : { x: from.x + point![0], y: from.y + point![1] }
        }, at)
        const i = (Math.floor(y) * width + Math.floor(x)) * 4
        return [...data.subarray(i, i + 3)]
      }
      /** Near the colour: the display's colour profile shifts it a little. */
      const expectColor = (at: Parameters<typeof colorAt>[0], hex: string) => expect.poll(async () =>
        Math.max(...(await colorAt(at)).map((value, i) => Math.abs(value - parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)))), { message: hex }).toBeLessThanOrEqual(40)
      await open()

      await test.step('시간표 머리 다섯과 오른쪽 끝 · 1280 안에 다 들어감', async () => {
        expect(await page.locator('.wt-controls').locator('button, select').evaluateAll((items) => items.map((item) =>
          [item.getAttribute('aria-label'), item.getBoundingClientRect().width]))).toEqual([
          ['재생', 40], ['이전 컷', 36], ['다음 컷', 36], ['재생 속도', 60], ['반복', 40]])
        expect(await page.locator('.wt-end').getByRole('button').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label'))))
          .toEqual(['앞 컷 겹치기', '뒤 컷 겹치기', '+ 레이어', '+ 컷'])
        await button('재생').focus()
        for (const name of ['이전 컷', '다음 컷']) {
          await page.keyboard.press('Tab')
          await expect(page.getByRole('tooltip')).toHaveText(name)
        }
        await page.keyboard.press('Escape')
        for (const selector of ['.ws-bar-tools', '.fx-slot', '.wt-end', '.wt-controls', '.fx-floor-row']) {
          expect(await page.locator(selector).evaluate((node) => node.scrollWidth <= node.clientWidth + 1), selector).toBe(true)
        }
        expect(await page.locator('.wt-end').evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(1280)
      })
      const before = await places()

      await test.step('바닥: 기본은 어둡게, 밝게와 타일셋, 땅은 캐릭터 발에서 시작', async () => {
        await expect(floor('어둡게')).toHaveAttribute('aria-pressed', 'true')
        const outside = await colorAt({ point: [20, 60] })
        await expectColor({ point: [20, 408] }, '#202020')
        await floorRow.scrollIntoViewIfNeeded()
        await floor('밝게').click()
        await expect(floor('밝게')).toHaveAttribute('aria-pressed', 'true')
        await expectColor({ point: [20, 408] }, '#cfcfcf')
        expect(await colorAt({ point: [20, 60] })).toEqual(outside)
        await button('보기').click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        await expectColor({ point: [20, 60] }, '#ffffff')
        await expectColor({ point: [20, 408] }, '#cfcfcf')
        await button('보기').click()
        await page.getByRole('menuitemradio', { name: '체크' }).click()
        const ground = () => page.evaluate(() => [document.querySelector('.fx-ground')!.getBoundingClientRect().top, document.querySelector('.ed-art')!.getBoundingClientRect().bottom])
        const [top, foot] = await ground()
        expect(Math.abs(top - foot)).toBeLessThan(1)
        await button('확대').click()
        await expect.poll(async () => { const [a, b] = await ground(); return Math.abs(a - b) }).toBeLessThan(1)
        await button('축소').click()
        await expect.poll(() => readPreview(fx.root, fx.assetId)).toMatchObject({ floor: { kind: 'light' } })

        await floor('타일셋').click()
        const which = page.getByLabel('바닥 타일셋')
        await expect(which).toHaveValue(fx.stone)
        await expectColor({ point: [20, 408] }, '#808890')
        await which.selectOption(fx.grass)
        await expectColor({ point: [20, 408] }, '#2f8f4f')
        await shot(page, 'fx-floor-tileset')
        await floor('밝게').click()
        expect(await places()).toEqual(before)
      })

      await test.step('한 컷씩: 멈춘 채 앞뒤로, 끝에서는 돌아가고, 재생 중이면 보던 컷에서 멈춰 넘긴다', async () => {
        await page.locator('[data-row-id="character"]').getByRole('button', { name: '캐릭터 참고 · 숨김' }).click()
        await expect(page.getByRole('img', { name: '캐릭터 참고' })).toBeVisible()
        await heads.first().click()
        await button('다음 컷').click()
        await button('다음 컷').click()
        await expect(heads.nth(2)).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('.ws-info')).toContainText('컷 3 · 100ms')
        await shot(page, 'fx-floor-light-step')
        for (const _ of [1, 2, 3]) await button('이전 컷').click()
        await expect(heads.nth(5)).toHaveAttribute('aria-pressed', 'true')
        await button('다음 컷').click()
        await expect(heads.first()).toHaveAttribute('aria-pressed', 'true')
        await pauseClock(page)
        await button('재생').click()
        await page.clock.runFor(350)
        await expect(state).toHaveText('재생 중 · 컷 4')
        await button('다음 컷').click()
        await expect(button('재생')).toBeVisible()
        await expect(heads.nth(4)).toHaveAttribute('aria-pressed', 'true')
        await page.clock.resume()
        expect(await places()).toEqual(before)
      })

      await test.step('이전 판과 비교: 밀어 보기와 겹쳐 보기, 보는 동안 읽기만', async () => {
        // 작업본이 1판과 같은 동안.
        await expect(page.getByText('이전 컷 없음')).toBeVisible()
        await heads.nth(2).click()
        await floor('어둡게').click()
        // 3번 컷에 흰 점 하나: 1판에는 없는 칸(왼쪽 4, 위 4).
        const art = (await page.locator('.ed-hit').boundingBox())!
        await page.getByRole('button', { name: WHITE, exact: true }).click()
        await page.locator('.ed-hit').click({ position: { x: art.width * 4.5 / 32, y: art.height * 4.5 / 32 } })
        const prior = page.getByLabel('이전 판 비교')
        await expect(prior).toBeVisible()
        await page.mouse.move(5, 5)
        await expectColor({ cell: [4, 4] }, WHITE)
        const hash = documentHash((await fx.frames.readDraft()).document)

        await prior.selectOption(String(fx.version))
        await expect(state).toHaveText(`${fx.version}판과 비교 · 읽기만`)
        await expect(page.locator('.fx-side-prior')).toHaveText(`${fx.version}판`)
        await expect(page.locator('.fx-side-now')).toHaveText('작업본')
        const divider = page.getByRole('slider', { name: '이전 판과 작업본 비교' })
        const opacity = page.getByRole('slider', { name: '투명도' })
        await expect(opacity).toBeDisabled()
        await divider.fill('50')
        await expectColor({ cell: [4, 4] }, '#141414')
        await divider.fill('5')
        await expectColor({ cell: [4, 4] }, WHITE)
        await divider.fill('50')
        await shot(page, 'fx-compare-slide')
        expect(await places()).toEqual(before)

        for (const name of ['연필', '지우개', '+ 레이어', '+ 컷', '되돌리기']) await expect(button(name)).toHaveAttribute('aria-disabled', 'true')
        await expect(button('컷 수 바꾸기')).toHaveAttribute('aria-disabled', 'true')
        await expect(page.locator('.ws-tools [aria-pressed="true"]')).toHaveCount(0)
        await expect(page.locator('.ed-hit')).toHaveCount(0)
        await expect(page.locator('.wt-cut-handle')).toHaveCount(0)

        await button('겹쳐 보기').click()
        await expect(divider).toHaveCount(0)
        await opacity.fill('0')
        await expectColor({ cell: [4, 4] }, '#141414')
        await opacity.fill('100')
        await expectColor({ cell: [4, 4] }, WHITE)
        await opacity.fill('50')
        await shot(page, 'fx-compare-overlay')
        expect(await places()).toEqual(before)
        expect(await page.locator('.fx-slot').evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)

        // 한 컷 넘겨도, 재생해도 비교는 이어진다. 「캐릭터 참고」 줄을 고르면 그 자리는 그 줄의 장면.
        await button('다음 컷').click()
        await expect(heads.nth(3)).toHaveAttribute('aria-pressed', 'true')
        await expect(state).toHaveText(`${fx.version}판과 비교 · 읽기만`)
        await button('재생').click()
        await expect(state).toHaveText(/재생 중/)
        await expect(page.getByRole('img', { name: '이전 판' })).toBeVisible()
        expect(await places()).toEqual(before)
        await button('멈춤').click()
        await page.locator('[data-row-id="character"] .wt-row-name').click()
        await expect(page.getByLabel('공격자')).toBeVisible()
        const rowName = page.locator('[data-row-id="character"] .wt-row-name')
        await expect(rowName).toHaveText('캐릭터 참고')
        expect(await rowName.evaluate((node) => node.scrollWidth <= node.clientWidth), '고른 줄의 이름이 잘리지 않음').toBe(true)
        await shot(page, 'fx-character-row')
        // 왼쪽을 봐도 1판은 왼쪽, 작업본은 오른쪽.
        await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '왼쪽', exact: true }).click()
        await page.locator('[data-row-id="effect"] .wt-row-name, [data-row-id^="layer:"] .wt-row-name').first().click()
        await heads.nth(2).click()
        await button('밀어 보기').click()
        await divider.fill('50')
        await expectColor({ cell: [27, 4] }, WHITE)
        await divider.fill('100')
        await expectColor({ cell: [27, 4] }, '#141414')

        await prior.selectOption('')
        await expect(page.locator('.ed-hit')).toBeVisible()
        await expect(button('연필')).toHaveAttribute('aria-pressed', 'true')
        expect(documentHash((await fx.frames.readDraft()).document)).toBe(hash)
        expect(await places()).toEqual(before)
      })

      await test.step('고른 바닥은 preview.json에 남고 다시 열어도 그대로', async () => {
        await expect.poll(() => readPreview(fx.root, fx.assetId)).toMatchObject({ floor: { kind: 'dark' }, facing: 'left' })
        await floor('타일셋').click()
        await expect.poll(() => readPreview(fx.root, fx.assetId)).toMatchObject({ floor: { kind: 'tileset', assetId: fx.stone } })
        await page.reload()
        await open()
        await expect(page.getByLabel('바닥 타일셋')).toHaveValue(fx.stone)
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W87: 확정 판이 없으면 비교할 수 없고, 한 컷이면 시간표 머리가 같은 자리에서 흐리고, 레이어 이펙트는 재생 끝 안에서 40ms씩 넘긴다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w87-fx-edge-'))
  try {
    registerBuiltinMethods()
    const root = join(temp, 'library')
    const lib = await createLibrary(root, '판 없음과 한 컷 시험')
    for (const [name, frameCount] of [['판 없는 불꽃', 3], ['한 컷 불꽃', 1]] as const) {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
        settings: { kind: 'effect', effect: { frameWidth: SIZE, frameHeight: SIZE, frameCount, durationMs: 100, loop: true } } })
      const first = new StageStore<PixelDocument>(asset, '02-pixel')
      await first.createDraft(pixelDocument(SIZE, SIZE, [BLUE, TEAL, WHITE], await asset.blobs.put(encodePng(flame(8)), 'png')), 'human')
      await first.commitVersion('human')
      await prepareEffectWorkspace({ root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE })
      expect(await new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE).latestVersion()).toBeNull()
    }
    // 100ms 이펙트: 눈금은 시전 1000ms까지 그려진다.
    await layeredEffect(lib, '짧은 마법진', (put) => {
      const doc = magicCircle(put)
      return { ...doc, layers: doc.layers.flatMap((layer) => layer.id === 'rune' && layer.body.kind === 'frames' && layer.play ? [{ ...layer, speed: 1,
        play: { ...layer.play, delayMs: 0, lasts: 'once' as const }, body: { ...layer.body, cuts: layer.body.cuts.slice(0, 2).map((cut) => ({ ...cut, durationMs: 50 })) } }] : []) }
    })
    const user = join(temp, 'user')
    await mkdir(user)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      const button = (label: string) => page.getByRole('button', { name: label, exact: true })
      const heads = page.locator('.wt-cut')
      const controls = ['재생', '이전 컷', '다음 컷', '반복']
      const places = () => page.locator('.wt-controls').locator('button, select').evaluateAll((items) => items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect()
        return [x, y, width, height]
      }))
      const leave = () => button('라이브러리').first().click()

      await button('판 없는 불꽃').click()
      await expect(heads).toHaveCount(3)
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(page.getByText('이전 컷 없음')).toBeVisible()
      // 고쳐도 견줄 판은 생기지 않고, 계속 그릴 수 있다(첫 컷은 잠겨 있어 둘째 컷에).
      await heads.nth(1).click()
      await expect(page.locator('.ws-state')).toContainText('컷 2')
      await expect(page.locator('.ed-hit')).toBeVisible()
      await button(WHITE).click()
      await page.locator('.ed-hit').click({ position: { x: 20, y: 20 } })
      await expect(button('되돌리기')).toBeEnabled()
      await expect(page.getByText('이전 컷 없음')).toBeVisible()
      await expect(page.getByLabel('이전 판 비교')).toHaveCount(0)
      await expect(button('밀어 보기')).toHaveCount(0)
      await expect(button('연필')).toBeEnabled()
      for (const name of controls) await expect(button(name)).toBeEnabled()
      const before = await places()
      await leave()

      await button('한 컷 불꽃').click()
      await expect(heads).toHaveCount(1)
      await expect(page.locator('.ed-hit')).toBeVisible()
      for (const name of controls) await expect(button(name)).toBeDisabled()
      await expect(page.getByLabel('재생 속도')).toBeDisabled()
      expect(await places()).toEqual(before)
      await shot(page, 'fx-one-cut')
      await leave()

      await button('짧은 마법진').click()
      const info = page.locator('.ws-info')
      await expect(info).toContainText(' · 0ms')
      await button('이전 컷').click()
      await expect(info).toContainText(' · 80ms')
      await button('다음 컷').click()
      await expect(info).toContainText(' · 0ms')
      // 재생이 끝난 뒤의 눈금에서도 재생 구간으로 돌아온다.
      await page.getByLabel('장면 시각').fill('900')
      await expect(info).toContainText(' · 900ms')
      await button('이전 컷').click()
      await expect(info).toContainText(' · 80ms')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
