import { openPart, pickMethod } from './newAsset'
import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { createEffectSet, readEffectSetVersion } from '../../src/core/effectSets'
import { readPreview } from '../../src/core/effectPreview'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { importPicture } from '../../src/core/importPicture'
import { createMotion } from '../../src/core/stages/motions'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE, PROP_LAYERS_STAGE } from '../../src/shared/kinds'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { backToLibrary, button, lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

test('8. 토리의 동작을 보며 불꽃 이펙트 만들기', async ({}, testInfo) => {
  test.setTimeout(180_000)
  test.skip(!process.env.AIXEL_TEST_PYTHON, '불꽃 픽셀화에 필요한 Pillow·NumPy가 설치된 시험용 Python이 없습니다.')
  const fixture = await lnFixture('W97 토리의 불꽃')
  try {
    const { root } = fixture.library
    const spark = blankImage(128, 128)
    for (let y = 22; y < 106; y++) for (let x = 29; x < 99; x++) {
      const width = Math.min((y - 22) * 0.62, (107 - y) * 1.6)
      if (Math.abs(x - 64 + Math.sin(y / 18) * 9) < width) setPixel(spark, x, y, y > 76 ? '#ffc45b' : '#ec5a34')
    }
    const sparkFile = join(fixture.dir, 'spark.png')
    await writeFile(sparkFile, encodePng(spark))
    const heroImage = blankImage(32, 32)
    for (let y = 6; y < 29; y++) for (let x = 5; x < 22; x++) setPixel(heroImage, x, y, y < 12 ? '#df9971' : '#304568')
    const heroFile = join(fixture.dir, 'tori.png')
    await writeFile(heroFile, encodePng(heroImage))
    const { assetId } = await importPicture(fixture.library, heroFile, { name: '토리', palette: ['#df9971', '#304568'] })
    const hero = await openAsset(fixture.library, assetId)
    const pose = await new StageStore<PixelDocument>(hero, '04-touch').commitVersion('human')
    const { stageId } = await createMotion({ root, assetId }, { name: '등불 휘두르기', description: '등불을 휘두른다', frameCount: 3, loop: false })
    const poseCut = pose.document.frames[0].id
    await new StageStore<PixelDocument>(hero, stageId).createDraft({
      ...pose.document,
      frames: [{ id: poseCut, durationMs: 100 }, { id: 'm2', durationMs: 100 }, { id: 'm3', durationMs: 100 }],
      layers: pose.document.layers.map(layer => 'cels' in layer ? { ...layer,
        cels: { ...layer.cels, m2: { ...layer.cels[poseCut], x: 1 }, m3: { ...layer.cels[poseCut], x: 2 } } } : layer)
    }, 'human')
    const setId = await createEffectSet(fixture.library, { template: 'fireball', name: '등불 불꽃 묶음' })
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'w97-effect.json'), {
      schemaVersion: 1, gameId: 'w97-effect', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#ec5a34', '#ffc45b'], style: null, referenceHeight: 32, characters: [], items: []
    })
    await fixture.settings({ defaultTool: 'codex', pythonPath: process.env.AIXEL_TEST_PYTHON })
    await fixture.ai.setPlan({ designFiles: [sparkFile], style: { pixelize: {} } })

    const locateEffect = async (name: string) => {
      for (const id of await listAssetIds(fixture.library)) {
        const asset = await openAsset(fixture.library, id)
        if (asset.meta.name === name) return asset
      }
      throw new Error('만든 이펙트 없음 · ' + name)
    }

    await fixture.run(async page => {
      const shot = (name: string) => {
        const file = `08-${name}.png`
        const output = process.env.W97_WALK_SHOTS
        return page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
      }
      const next = page.locator('.ws-next')
      const cuts = page.locator('.wt-cut')
      const classicInView = async (file: string) => {
        await expect(page.getByRole('toolbar').getByText('단계 화면으로 열기')).toHaveCount(0)
        await button(page, '보기').click()
        await expect(page.getByRole('menu', { name: '보기', exact: true }).getByRole('menuitem', { name: '단계 화면으로 열기' })).toBeVisible()
        await shot(file)
        await page.keyboard.press('Escape')
      }
      const newEffect = async (mode: string, name: string) => {
        await button(page, '새 에셋 만들기').click()
        await button(page, '이펙트').click()
        await pickMethod(page, mode, '만드는 법')
        const nameField = page.locator('#new-name').or(page.getByLabel('이름', { exact: true }))
        await nameField.fill(name)
      }
      await test.step('「이펙트」 → 「만드는 법」 → 「그림으로 만들기」 → 「첫 컷」', async () => {
        await newEffect('그림으로 만들기', '등불 불꽃')
        await openPart(page, 'film')
        await page.getByLabel('컷 수', { exact: true }).fill('3')
        await page.locator('#new-request').fill('등불에서 튀는 주황 불꽃')
        await button(page, /^에셋 만들기/).click()
        const candidate = page.locator('.dw-candidates').getByRole('button', { name: '시안 1', exact: true })
        await candidate.click({ timeout: 30_000 })
        await next.click()
        await button(page, '건너뛰기').click()
        await expect(currentStage(page)).toHaveText('픽셀화')
        await fixture.ai.setPlan({ style: { pixelize: {} } })
        await next.click()
        await expect(next).toHaveText(/^받기 · /, { timeout: 30_000 })
        await shot('01-first-cut-preview')
        await next.click()
        await expect(page.getByRole('heading', { name: '픽셀', exact: true }).or(cuts.first())).toBeVisible()
        const effect = await locateEffect('등불 불꽃')
        if (await page.getByRole('heading', { name: '픽셀', exact: true }).isVisible()) {
          await button(page, '받기').click()
          await button(page, '1판으로 확정').click()
          await expect.poll(async () => (await new StageStore<PixelDocument>(effect, '02-pixel').latestVersion())?.version).toBe(1)
          await page.locator('.strip-box[title="프레임"]').click()
        }
        await expect(currentStage(page)).toHaveText('프레임')
        await expect(cuts.first()).toBeVisible()
        await classicInView('s1-f07-frames')
        const { document } = await new StageStore<PixelDocument>(effect, EFFECT_FRAMES_STAGE).readDraft()
        expect(document.frames).toHaveLength(3)
        const first = await renderFrame(document, { blobs: effect.blobs }, document.frames[0].id, BODY_KINDS)
        expect(first.data.some((value, index) => index % 4 === 3 && value > 0)).toBe(true)
        await expect.soft(page.locator('.ws-tab').filter({ hasText: '픽셀 (첫 컷)' })).toBeVisible({ timeout: 1_000 })
        await shot('01-first-cut')
      })

      await test.step('「프레임」 → 「캐릭터 참고」 → 「공격자」, 「시작 컷」, 「보는 쪽」', async () => {
        const row = page.locator('.ws-row').filter({ has: page.locator('.wt-row-name', { hasText: '캐릭터 참고' }) })
        await row.locator('.wt-row-name').click()
        await page.getByLabel('공격자').selectOption({ label: '토리 · 등불 휘두르기' })
        const reference = page.getByRole('img', { name: '캐릭터 참고' })
        const scene = page.locator('.fx-stage .ed-art')
        const pixels = async (style?: string) => decodePng(await scene.screenshot({ scale: 'css', style }))
        const colors = (image: Awaited<ReturnType<typeof pixels>>, match: (r: number, g: number, b: number) => boolean) => {
          const positions: number[] = []
          for (let i = 0; i < image.data.length; i += 4) {
            const [r, g, b] = image.data.subarray(i, i + 3)
            if (match(r, g, b)) positions.push(i / 4)
          }
          return positions
        }
        const blue = (r: number, g: number, b: number) => b - g > 20 && g - r > 8
        const flame = (r: number, g: number, b: number) => r - b > 95 && g - b > 24
        const readScene = async () => {
          await reference.evaluate((img: HTMLImageElement) => img.decode())
          const combined = await pixels()
          const character = await pixels('.fx-stage .ed-art > .ed-layer { visibility: hidden }')
          const effect = await pixels('.fx-stage .fx-character { visibility: hidden }')
          const characterPixels = colors(character, blue)
          const foreground = new Set(colors(effect, flame))
          const overlap = characterPixels.filter(index => foreground.has(index))
          expect(colors(combined, blue).length).toBeGreaterThan(0)
          expect(overlap.length).toBeGreaterThan(0)
          for (const index of overlap) {
            const offset = index * 4
            if (combined.data.subarray(offset, offset + 4).some((value, channel) => value !== effect.data[offset + channel])) {
              throw new Error(`불꽃이 토리 앞에 그려지지 않은 픽셀 · ${index % combined.width}, ${Math.floor(index / combined.width)}`)
            }
          }
          return { blueX: characterPixels.map(index => index % character.width), width: character.width }
        }
        await expect(reference).toBeVisible()
        const firstSource = await reference.getAttribute('src')
        await shot('02-character-first')
        const first = await readScene()
        await page.getByLabel('시작 컷').selectOption('2')
        await expect(reference).not.toHaveAttribute('src', firstSource!)
        const second = await readScene()
        expect(second.blueX).not.toEqual(first.blueX)
        await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '왼쪽', exact: true }).click()
        const left = await readScene()
        expect(left.blueX).not.toEqual(second.blueX)
        expect(Math.abs(Math.min(...left.blueX) + Math.max(...second.blueX) + 1 - left.width)).toBeLessThanOrEqual(1)
        await expect(row.locator('.wt-row-note')).toHaveAttribute('title', '토리 · 시작 컷 2 · 왼쪽')
        await expect(page.getByRole('img', { name: '캐릭터 참고' })).toBeVisible()
        const effect = await locateEffect('등불 불꽃')
        await expect.poll(() => readPreview(root, effect.meta.assetId)).toMatchObject({
          attacker: { assetId, motion: stageId }, startCut: 2, facing: 'left'
        })
        await shot('02-character-reference')
        await button(page, '보기').click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        await expect(page.locator('.fx-stage')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await expect(page.locator('.fx-stage')).toHaveAttribute('data-floor', 'dark')
        await shot('02-effect-background')
        await button(page, '보기').click()
        await page.getByRole('menuitemradio', { name: '체크' }).click()
      })

      await test.step('「프레임」 → 「그리기 요청」 → 「마무리」', async () => {
        const frame = blankImage(32, 32)
        for (let y = 7; y < 25; y++) for (let x = 9; x < 23; x++) if (Math.abs(x - 16) < (y - 6) / 2) setPixel(frame, x, y, '#ec5a34')
        const frameFile = join(fixture.dir, 'effect-cut.png')
        await writeFile(frameFile, encodePng(frame))
        await fixture.ai.setPlan({ directCutFile: frameFile })
        await button(page, '그림 이펙트').click()
        await cuts.last().click()
        await button(page, '연필').click()
        await page.locator('.ed-hit').click()
        await expect(button(page, '사이 컷 요청')).toBeEnabled()
        await cuts.first().click()
        await expect(button(page, '잠금 해제')).toBeEnabled()
        await cuts.nth(1).click()
        await button(page, '사이 컷 요청').click()
        const dialog = page.getByRole('dialog').filter({ has: button(page, '그리기 요청') })
        await expect(dialog.getByRole('checkbox', { name: /컷 2/ })).toBeChecked()
        await dialog.getByRole('button', { name: '그리기 요청', exact: true }).click()
        await expect(button(page, '후보 받기')).toBeEnabled({ timeout: 30_000 })
        await shot('03-effect-candidate')
        const effect = await locateEffect('등불 불꽃')
        const frames = new StageStore<PixelDocument>(effect, EFFECT_FRAMES_STAGE)
        const before = (await frames.readDraft()).document
        const cut = before.frames[1].id
        const beforeCut = await renderFrame(before, { blobs: effect.blobs }, cut, BODY_KINDS)
        await button(page, '후보 받기').click()
        await expect(next).toHaveText('마무리')
        await next.click()
        await expect(next).toHaveText('게임에 보내기', { timeout: 30_000 })
        const finish = await new StageStore<PixelDocument>(effect, EFFECT_FINISH_STAGE).readDraft()
        expect(finish.document.frames.map(frame => frame.id)).toEqual(before.frames.map(frame => frame.id))
        const bakedCut = await renderFrame(finish.document, { blobs: effect.blobs }, cut, BODY_KINDS)
        expect(bakedCut.data.some((value, index) => index % 4 === 3 && value > 0)).toBe(true)
        expect(Buffer.from(bakedCut.data).equals(Buffer.from(beforeCut.data))).toBe(false)
        await shot('03-effect-finish')
        await expect.soft(currentStage(page)).toHaveText('마무리', { timeout: 1_000 })
        await openStage(page, /^프레임$/)
        await expect.soft(page.locator('.ws-tab[aria-current="step"] .ws-tab-name')).toHaveText('프레임', { timeout: 1_000 })
        await expect.soft(page.locator('.ws-status')).not.toContainText('마무리 완료', { timeout: 1_000 })
        await shot('03-effect-back-to-frames')
        await openStage(page, /^마무리$/)
      })

      await test.step('「값으로 만들기」 또는 「레이어로 만들기」 → 「+ 레이어」', async () => {
        await backToLibrary(page)
        await newEffect('레이어로 만들기', '불꽃과 잔상')
        await page.getByLabel('이펙트 템플릿').getByRole('button', { name: /^마법진/ }).click()
        await button(page, /^레이어 이펙트 만들기/).click()
        const addLayer = button(page, '+ 레이어')
        await expect(addLayer).toBeEnabled()
        await classicInView('s1-f07-layers')
        await button(page, '장면 설정').click()
        const settings = button(page, '장면 설정')
        await expect(settings).toHaveAttribute('aria-expanded', 'true')
        await addLayer.click()
        await shot('04-layer-scene-and-add')
        await expect.soft(settings).toHaveAttribute('aria-expanded', 'false', { timeout: 1_000 })
        await addLayer.click()
        if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
        const effect = await locateEffect('불꽃과 잔상')
        const layers = new StageStore<PixelDocument>(effect, PROP_LAYERS_STAGE)
        const before = (await layers.readDraft()).document.layered?.layers.length ?? 0
        await addLayer.click()
        await expect(addLayer).toHaveAttribute('aria-expanded', 'true')
        await page.getByRole('group', { name: '레이어 추가' }).getByRole('button', { name: '흐르는 그림', exact: true }).click()
        await expect(page.locator('.wt-row-name').getByText('흐르는 그림').first()).toBeVisible()
        await expect.poll(async () => (await layers.readDraft()).document.layered?.layers).toHaveLength(before + 1)
        await shot('04-layer-add')
      })

      await test.step('값 이펙트에서 「장면 설정」과 「값 후보」 전환', async () => {
        await backToLibrary(page)
        await newEffect('값으로 만들기', '첫 베기')
        await button(page, '빈 편집기').click()
        const settings = button(page, '장면 설정')
        const candidates = button(page, '값 후보')
        await settings.click()
        await candidates.click()
        await shot('04-value-scene-and-candidates')
        await expect.soft(settings).toHaveAttribute('aria-expanded', 'false', { timeout: 1_000 })
        await expect(candidates).toHaveAttribute('aria-expanded', 'true')
        if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
        await settings.click()
        await expect.soft(candidates).toHaveAttribute('aria-expanded', 'false', { timeout: 1_000 })
        await expect(settings).toHaveAttribute('aria-expanded', 'true')
      })

      await test.step('「스킬 그림 묶음」 → 「사라짐」 → 「판으로 저장」 → 「게임에 보내기」', async () => {
        await backToLibrary(page)
        await page.getByLabel('에셋 종류').selectOption({ label: '스킬 그림 묶음' })
        await button(page, '등불 불꽃 묶음').click()
        await button(page, '사라짐').click()
        const end = page.getByRole('region', { name: '사라짐' })
        await end.getByRole('button', { name: '새로', exact: true }).click()
        await end.getByLabel('사라짐 시작 모양').selectOption({ label: '바닥 먼지' })
        await end.getByRole('button', { name: '만들어 넣기', exact: true }).click()
        await expect(page.getByRole('region', { name: '이어 보기' }).locator('.effect-set-strip span')).toHaveCount(4)
        await button(page, '판으로 저장').click()
        await expect(page.getByTestId('set-head')).toContainText('2판')
        const saved = await readEffectSetVersion(fixture.library, setId, 2)
        expect(saved.phases.end?.assetId).toBeTruthy()
        await expect(button(page, '게임에 보내기')).toBeEnabled()
        await shot('05-effect-set')
        await button(page, '게임에 보내기').click()
        const send = page.getByRole('dialog', { name: '게임에 보내기 · 등불 불꽃 묶음' })
        await expect(send).toBeVisible()
        await send.getByLabel('받는 게임').selectOption('w97-effect')
        await send.getByRole('button', { name: '게임에 보내기', exact: true }).click()
        await expect(send.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
        const exported = JSON.parse(await readFile(join(join(root, 'exports-by-game', 'w97-effect', setId), 'set.json'), 'utf8'))
        expect(exported.phases.end).toBe(saved.phases.end?.assetId)
        const endBundle = await readFile(join(join(root, 'exports-by-game', 'w97-effect', setId), 'effects', exported.phases.end, 'export.json'), 'utf8')
        expect(JSON.parse(endBundle).kind).toBe('effect')
        await shot('05-effect-set-sent')
      })
    })
  } finally {
    await fixture.dispose()
  }
})
