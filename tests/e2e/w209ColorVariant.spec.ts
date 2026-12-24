import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { pixelDocument } from '../../src/core/stages/pictures'

const RED = '#ac3232', SHADE = '#7a2432', BROWN = '#663931', SKIN = '#d9a066', GREEN = '#438828'
const PALETTE = [RED, SHADE, BROWN, SKIN, GREEN]

function sample(canvas: Locator, x: number, y: number) {
  return canvas.evaluate((element: HTMLCanvasElement, point) =>
    Array.from(element.getContext('2d')!.getImageData(point.x, point.y, 1, 1).data).slice(0, 3), { x, y })
}

test('그림 색을 찾아 끌어 바꾸고, 낱색을 떼고, 저장한 변형에 원본의 새 판을 알린다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-color-variant-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '색 변형 시험')
    const picture = blankImage(16, 16)
    // Opaque corners fix the framing. The muted shade borders skin on three sides.
    for (const [x, y, color] of [
      [0, 0, SKIN], [15, 15, SKIN], [5, 4, SKIN], [4, 5, SKIN], [5, 6, SKIN],
      [5, 5, BROWN], [6, 5, RED], [7, 5, SHADE],
    ] as const) setPixel(picture, x, y, color)
    const png = encodePng(picture)
    const image = join(temp, 'source.png')
    await writeFile(image, png)
    const { assetId } = await importPicture(lib, image, { name: '창병', palette: PALETTE })
    const original = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    await original.commitVersion('human')
    const { asset: item } = await createKindAsset({ root: lib.root, name: '검', request: '검', gameId: null,
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } } })
    const { asset: prop } = await createKindAsset({ root: lib.root, name: '상자', request: '상자', gameId: null,
      settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 2, view: 'side', light: null, exitFrame: false } } })
    for (const [asset, finish] of [
      [item, { kind: 'item', grip: null }],
      [prop, { kind: 'prop', anchor: { x: 8, y: 16 }, collision: { x: 4, y: 10, width: 8, height: 6 }, light: null }],
    ] as const) {
      const stage = new StageStore<PixelDocument>(asset, '05-' + finish.kind)
      const doc = pixelDocument(16, 16, PALETTE, await asset.blobs.put(png, 'png'))
      await stage.createDraft({ ...doc, finish }, 'human')
      await stage.commitVersion('human')
    }

    const app = await electron.launch({ args: ['.'], env: {
      ...process.env, AIXEL_USER_DATA: join(temp, 'user'), AIXEL_LIBRARY: lib.root,
    } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const dialog = page.getByRole('dialog', { name: '색 변형 만들기' })
      const canvas = dialog.getByLabel('변형 그림', { exact: true })
      const red = dialog.getByRole('button', { name: /^그림 색 묶음 .*빨강$/ })
      const green = dialog.getByRole('button', { name: /^팔레트 색 묶음 .*연두$/ })
      const groups = dialog.locator('.variant-group')
      const open = async (name: string) => {
        await button(name + ' 할 일').click()
        await button('색 변형 만들기').click()
        await expect(canvas).toBeVisible()
      }
      const apply = async () => {
        const targetPosition = await canvas.evaluate((el: HTMLCanvasElement) => ({
          x: 6.5 * el.clientWidth / el.width, y: 5.5 * el.clientHeight / el.height,
        }))
        await green.dragTo(canvas, { targetPosition })
        await page.mouse.move(4, 4)
        await expect.poll(() => sample(canvas, 6, 5)).toEqual([67, 136, 40])
        expect(await sample(canvas, 5, 5)).toEqual([102, 57, 49])
      }
      const save = async (name: string) => {
        await button('새 에셋으로 저장').click()
        await expect(dialog).toBeHidden()
        await expect(button(name + ' 2')).toBeVisible()
      }
      await open('창병')
      await expect(groups).toHaveCount(2)
      const redPixel = await sample(canvas, 6, 5)
      await red.hover()
      await expect.poll(async () => (await sample(canvas, 6, 5))[0]).toBeGreaterThan(redPixel[0])
      expect(await sample(canvas, 5, 5)).toEqual([102, 57, 49])
      const split = () => dialog.locator('.variant-group [title="' + SHADE + '"]').dragTo(dialog.getByText('낱색 떼어 놓기'))
      await split()
      await expect(groups).toHaveCount(3)
      await button('되돌리기').click()
      await expect(groups).toHaveCount(2)
      await split()
      await apply()
      expect(await sample(canvas, 7, 5)).toEqual([122, 36, 50])
      await button('되돌리기').click()
      await expect.poll(() => sample(canvas, 6, 5)).toEqual(redPixel)
      await apply()
      await save('창병')

      for (const name of ['검', '상자']) {
        await open(name)
        await apply()
        await save(name)
      }

      const draft = await original.readDraft()
      await original.replaceDraft({ ...draft.document, frames: draft.document.frames.map(frame =>
        ({ ...frame, durationMs: 125 })) }, 'human', { inputs: [], startedFrom: null }, draft)
      await original.commitVersion('human')
      await page.reload()
      const variant = page.getByRole('row').filter({ has: button('창병 2') })
      await expect(variant.getByText('원본에 새 판 있음')).toBeVisible()
      await button('창병 2 할 일').click()
      await expect(button('색 변형 다시 만들기')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
