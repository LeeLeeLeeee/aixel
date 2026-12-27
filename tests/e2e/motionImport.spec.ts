import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { registerBuiltinMethods } from '../../src/core/methods'
import { decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { duplicateFrame, setFrameDurations } from '../../src/core/methods/pixel/frameChanges'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { previewMotionGif } from '../../src/core/methods/pixel/exportGif'
import { documentHash, StageStore } from '../../src/core/stage'
import { versionRef } from '../../src/core/stages/state'
import { importMotion } from '../../src/core/stages/motionImport'
import { motionStageId, openMotion } from '../../src/core/stages/motions'
import { openTaskMotion } from './stageScreen'
import { prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, spirit, spiritImage, workDir } from './w74Tasks'

test('PNG 컷을 끌어 순서를 바꾸고 재생한 뒤 이름을 고쳐 확정한다', async ({}, testInfo) => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('J5 외부 PNG')
  try {
    const png = join(workDir(fixture), '기준.png')
    await writeFile(png, encodePng(spiritImage()))
    const { assetId } = await importPicture(fixture.library, png, { name: '시험 정령' })
    const asset = await openAsset(fixture.library, assetId)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const walk = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const image = decodePng(await readFile(resolve('tests/fixtures/w100-walk', `B-final-${index + 1}.png`)))
      setPixel(image, 3, 3, '#123456')
      image.data[(3 * image.width + 3) * 4 + 3] = 64
      setPixel(image, 4, 4, index === 1 ? '#112233' : null)
      return Array.from(encodePng(image))
    }))
    const files = ['w', 'e', 'n', 's', 'se', 'sw', 'ne', 'nw']
      .flatMap(id => (id === 'e' ? walk : walk.slice(0, 1)).map((bytes, index) => ({ name: `걷기-${id}-${index + 1}.png`, bytes })))
    const target = { assetId, root: fixture.library.root }
    await importMotion(target, { files: files.filter(file => file.name.startsWith('걷기-e-')).slice(0, 2)
      .map(({ name, bytes }) => ({ name, bytes: Uint8Array.from(bytes).buffer })), reordered: false, smooth: true })
    const directions = ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w'].map(id => ({
      id, frames: files.filter(file => file.name.startsWith(`걷기-${id}-`))
        .map(({ name }, index) => ({ file: name, durationMs: 100 + 10 * index }))
    }))
    files.push({ name: 'set.json', bytes: Array.from(Buffer.from(JSON.stringify({ directions, loop: true }))) })
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '시험 정령').first().click()
      await button(page, '동작').click()
      await page.locator('.ws-stage-nav .ws-task').click()
      await page.getByRole('menuitem', { name: /동작 가져오기/ }).click({ timeout: 8000 })
      const dialog = page.getByRole('dialog', { name: '동작 가져오기' })
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('input[type=file]')).toHaveCount(0)
      const transfer = await page.evaluateHandle(files => {
        const dt = new DataTransfer()
        for (const { name, bytes } of files) dt.items.add(new File([new Uint8Array(bytes)], name, { type: name === 'set.json' ? 'application/json' : 'image/png' }))
        return dt
      }, files)
      await dialog.dispatchEvent('drop', { dataTransfer: transfer })
      const included = dialog.getByRole('region', { name: '사용할 방향' })
      const omitted = dialog.getByRole('region', { name: '제외할 방향' })
      await expect(included.locator('li')).toHaveText(['오른쪽'])
      await expect(included.locator('img')).toHaveCount(1)
      await expect(omitted.locator('li')).toHaveText(['위쪽(뒷면)', '오른쪽 위', '왼쪽 위', '아래쪽(정면)', '오른쪽 아래', '왼쪽 아래', '왼쪽'])
      await expect(omitted.locator('img')).toHaveCount(7)
      await expect.poll(() => dialog.locator('img').evaluateAll(images => images.every(image => image instanceof HTMLImageElement && image.naturalWidth > 0))).toBe(true)
      const cuts = dialog.getByRole('list', { name: '컷 순서' })
      const first = cuts.getByRole('img', { name: '걷기-e-1.png' })
      await first.dragTo(cuts.getByRole('img', { name: '걷기-e-3.png' }))
      const reordered = cuts.getByRole('listitem').nth(2)
      await expect(reordered.getByRole('img')).toHaveAttribute('alt', '걷기-e-1.png')
      await expect(reordered).toHaveText('100ms')
      await expect(cuts.getByRole('listitem').first()).toHaveText('110ms')

      const player = dialog.getByRole('region', { name: '재생 미리 보기' })
      const image = player.getByRole('img')
      const initial = await image.getAttribute('src')
      await expect.poll(() => image.getAttribute('src')).not.toBe(initial)
      const secondFile = await cuts.getByRole('img', { name: '걷기-e-2.png' }).getAttribute('src')
      await expect.poll(() => player.evaluate(node => ({
        text: node.querySelector('p')?.textContent, src: node.querySelector('img')?.getAttribute('src')
      })), { intervals: [25] }).toEqual({ text: '1/8컷 · 110ms', src: secondFile })

      await dialog.getByRole('checkbox', { name: '외곽 부드럽게' }).uncheck()
      const name = dialog.getByRole('textbox', { name: '동작 이름' })
      const confirm = dialog.getByRole('button', { name: '동작으로 확정' })
      await expect(name).toHaveValue('걷기')
      await expect(confirm).toHaveCSS('background-color', 'rgb(251, 121, 77)')
      await confirm.click()
      await expect(dialog.getByRole('alert')).toContainText('이미 있습니다.')
      await name.fill('곁으로 걷기')
      const path = process.env.AIXEL_E2E_SHOTS
      await dialog.screenshot({ path: path ? join(path, 'j5-import-png.png') : testInfo.outputPath('import-png.png') })
      await confirm.click()
      await expect(dialog).toBeHidden()
      const { motions } = (await openAsset(fixture.library, assetId)).meta
      expect(Object.keys(motions)).toEqual(['걷기', '곁으로 걷기'])
      const motion = await openMotion({ ...target, stageId: motionStageId(motions['곁으로 걷기']) })
      expect(motion.frames.map(({ durationMs }) => durationMs)).toEqual([110, 120, 100, 130, 140, 150, 160, 170])
      const preview = decodePng(Buffer.from(motion.frames[0].preview.split(',')[1], 'base64'))
      expect(pixelAt(preview, 4, 4)).toBe('#112233')
      expect(pixelAt(preview, 3, 3)).toBeNull()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})


test('W203: 동작의 GIF 구간을 끌어서 고르고 4배로 저장한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('동작 GIF')
  try {
    const image = spiritImage()
    const png = join(workDir(fixture), '기준.png')
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(fixture.library, png, { name: '시험 정령' })
    const asset = await openAsset(fixture.library, assetId)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const target = { assetId, root: fixture.library.root }
    const files = [1, 2, 3].map(i => {
      setPixel(image, 2 + i, 3, '#123456')
      return { name: `반짝임-${i}.png`, bytes: Uint8Array.from(encodePng(image)).buffer }
    })
    const stageId = await importMotion(target, { files, reordered: false, smooth: false })
    const motion = await openMotion({ ...target, stageId })
    const frame = decodePng(Buffer.from(motion.frames[0].preview.split(',')[1], 'base64'))
    const output = join(workDir(fixture), '선택.gif')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      await app.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
      }, output)
      const page = await openPage(app)
      await button(page, '시험 정령').first().click()
      await openTaskMotion(page, '반짝임')
      await button(page, 'GIF로 저장').click()
      const dialog = page.getByRole('dialog', { name: 'GIF로 저장' })
      const cuts = dialog.locator('[data-gif-cut]')
      await expect(cuts).toHaveCount(3)
      await cuts.nth(1).dragTo(cuts.nth(2))
      await expect(dialog.getByRole('button', { name: '시작 컷 2번' })).toBeVisible()
      const end = dialog.getByRole('button', { name: '끝 컷 3번' })
      await end.press('ArrowLeft')
      await expect(dialog.getByRole('button', { name: '끝 컷 2번' })).toBeFocused()
      await dialog.getByRole('button', { name: '끝 컷 2번' }).press('ArrowRight')
      await expect(end).toBeFocused()
      await dialog.getByRole('button', { name: '4배', exact: true }).click()
      await expect(dialog).toContainText('2컷 · 200ms')
      // The preview steps down to a whole scale that shows the feet; the saved size stays 4배.
      const picture = dialog.getByRole('img', { name: /번 컷 미리보기$/ })
      for (const [height, scale] of [[1000, 4], [500, 3]] as const) {
        await page.setViewportSize({ width: 1440, height })
        await expect.poll(async () => (await picture.boundingBox())?.height).toBe(frame.height * scale)
        const [shown, place] = await Promise.all([picture.boundingBox(), dialog.locator('.ws-motion-gif-preview').boundingBox()])
        expect(shown!.y).toBeGreaterThanOrEqual(place!.y)
        expect(shown!.y + shown!.height).toBeLessThanOrEqual(place!.y + place!.height)
      }
      await expect(dialog).toContainText(`${frame.width * 4} × ${frame.height * 4}`)
      await dialog.getByRole('button', { name: 'GIF로 저장' }).click()
      await expect(dialog.getByRole('status')).toHaveText('GIF를 저장했습니다.')
      const gif = await readFile(output)
      expect(gif.toString('ascii', 0, 6)).toBe('GIF89a')
      expect([gif.readUInt16LE(6), gif.readUInt16LE(8)]).toEqual([frame.width * 4, frame.height * 4])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('동작의 확정판을 바꾸면 같은 시각의 컷과 그 판의 시간표를 보여 준다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('확정판 시간표')
  try {
    const { asset } = await spirit(fixture.library.root, '시험 정령', 'biped')
    const pixel = await new StageStore<PixelDocument>(asset, '02-pixel').commitVersion('human')
    const source = versionRef(asset, pixel)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixel.document, 'human', { inputs: [source], startedFrom: source })
    await touch.commitVersion('human')
    const target = { assetId: asset.meta.assetId, root: fixture.library.root }
    const files = [1, 2, 3].map(i => {
      const image = spiritImage()
      for (let x = 15; x < 33; x++) for (let y = 18; y >= 18 - 4 * i; y--) setPixel(image, x, y, '#2a7ace')
      return { name: `솟기-${i}.png`, bytes: Uint8Array.from(encodePng(image)).buffer }
    })
    const stageId = await importMotion(target, { files, reordered: false, smooth: false })
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const one = await stage.readVersion(1)
    const first = one.document.frames[0].id
    const last = one.document.frames[2].id
    const extra = duplicateFrame(one.document, first, 2)
    await stage.applyEdit({ author: 'human', baseHash: one.documentHash, changes: extra.changes })
    const doc = (await stage.readDraft()).document
    await stage.applyEdit({ author: 'human', baseHash: documentHash(doc), changes: setFrameDurations(doc, { [extra.frameId]: 40, [last]: 60 }) })
    const two = await stage.commitVersion('human', one.inputs)
    const expected = await previewMotionGif({ target: { ...target, stageId }, hash: one.documentHash, version: 1 })
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app, 1280, 800)
      await button(page, '시험 정령').first().click()
      await openTaskMotion(page, '솟기')
      const version = async (name: string) => {
        await button(page, /^판 ·/).click()
        await page.getByRole('group', { name: '판', exact: true }).getByRole('button', { name, exact: true }).click()
      }
      const cuts = page.locator('.wt-cut')
      const times = page.locator('.wt-column .wt-ms')
      const large = page.locator('img.ed-ws-archived')
      const small = page.getByRole('complementary', { name: '게임 크기' }).locator('figure img').first()
      await cuts.nth(3).click()
      await expect(cuts.nth(3)).toHaveAttribute('aria-pressed', 'true')
      await version('1판')
      await expect(large).toBeVisible()
      await expect(times).toHaveText(['100ms', '100ms', '100ms'])
      await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
      await expect(large).toHaveAttribute('src', expected.frames[2].picture)
      await expect(small).toHaveAttribute('src', expected.frames[2].picture)
      await version('2판')
      await expect(times).toHaveText(['100ms', '100ms', '40ms', '60ms'])
      await expect(cuts.nth(3)).toHaveAttribute('aria-pressed', 'true')
      await cuts.nth(1).click()
      await expect(large).toHaveAttribute('src', expected.frames[1].picture)
      await expect(small).toHaveAttribute('src', expected.frames[1].picture)
      await page.keyboard.press('.')
      await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
      await expect(large).toHaveAttribute('src', expected.frames[0].picture)
      const game = page.getByRole('complementary', { name: '게임 크기' })
      await game.getByRole('button', { name: '재생' }).click()
      await expect(large).toHaveAttribute('src', expected.frames[1].picture)
      await game.getByRole('button', { name: '멈춤' }).click()
      await version('작업본')
      await expect(cuts.nth(3)).toHaveAttribute('aria-pressed', 'true')
      expect(documentHash((await stage.readDraft()).document)).toBe(two.documentHash)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
