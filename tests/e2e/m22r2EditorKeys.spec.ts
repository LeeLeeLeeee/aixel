import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { EditorSession } from '../../src/main/editorService'
import { prepareTaskFixture, writeClassicSettings } from './taskFixture'

const RED = '#c0602e'

async function twoCutTouch(lib: Library, path: string) {
  const image = blankImage(24, 16)
  setPixel(image, 2, 2, RED)
  await writeFile(path, encodePng(image))
  const { assetId } = await importPicture(lib, path, { name: '키 순서', palette: [RED] })
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  const { document: doc } = await stage.readDraft()
  const layer = doc.layers[0]
  if (layer.kind !== 'pixel') throw new Error('no pixel layer')
  await stage.applyEdit({ author: 'tool:test', reason: '두번째 컷', baseHash: documentHash(doc), changes: [
    { type: 'value', path: ['frames'], before: doc.frames as never, after: [...doc.frames, { id: 'f2', durationMs: 120 }] as never },
    { type: 'value', path: ['layers', 0, 'cels'], before: layer.cels as never, after: { ...layer.cels, f2: layer.cels.f1 } as never }
  ] })
  return { assetId, stage }
}

test('팝업이 Delete를 먼저 받고, 재생을 멈춘 Delete는 떼기 전까지 칸을 지우지 않는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m22r2-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { stage } = await twoCutTouch(lib, join(temp, 'base.png'))
    const draftHash = async (): Promise<string> => documentHash((await stage.readDraft()).document)
    const before = await draftHash()
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '키 순서', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()
      const play = page.locator('.ed-bar').getByRole('button', { name: '재생', exact: true })
      const cut = page.locator('.ed-cut-chip')
      const palette = page.getByLabel('마우스 옆 팔레트', { exact: true })
      const stopped = page.getByText('재생 멈춤 · 다시 눌러 고치기', { exact: true })
      await play.click()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.down('p')
      await expect(palette).toBeVisible()
      await page.keyboard.down('p')
      await page.keyboard.up('p')
      await expect(palette).toBeVisible()
      await page.keyboard.press('Delete')
      await expect(palette).toBeVisible()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.press('Escape')
      await expect(palette).toHaveCount(0)
      await expect(cut).toContainText('재생 중')
      await page.keyboard.press('Delete')
      await expect(cut).not.toContainText('재생 중')
      await expect(stopped).toBeVisible()
      expect(await draftHash()).toBe(before)

      await page.keyboard.press('m')
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      await page.mouse.click(box.x + 2.5 * zoom, box.y + 2.5 * zoom)
      await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      await play.click()
      await expect(cut).toContainText('재생 중')
      await page.keyboard.down('Delete')
      await expect(cut).not.toContainText('재생 중')
      await page.keyboard.down('Delete')
      await page.keyboard.up('Delete')
      await expect(stopped).toBeVisible()
      expect(await draftHash()).toBe(before)
      await page.keyboard.press('Delete')
      await expect.poll(draftHash).not.toBe(before)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 E02 · 재생과 팝업을 닫아도 편집 조작이 제자리에 있고 고른 컷·레이어만 저장한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('두 컷 손질')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { assetId, stage } = await twoCutTouch(fixture.library, join(fixture.library.root, 'base.png'))
    const session = await EditorSession.open(fixture.library.root, assetId, '04-touch')
    const layerId = (await session.act({ type: 'addLayer', kind: 'pixel', name: '덧칠' }))!
    const before = (await stage.readDraft()).document
    await writeClassicSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('키 순서').click()
    await button('직접 고치기').click()
    const bar = page.locator('.ed-bar')
    const play = bar.getByRole('button', { name: '재생', exact: true })
    const pause = bar.getByRole('button', { name: '멈춤', exact: true })
    const pencil = button('연필')
    const cut = page.locator('.ed-cut-chip')
    const origin = async (control: typeof play) => {
      const box = (await control.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(36)
      return [box.x, box.y]
    }
    const playAt = await origin(play)
    const pencilAt = await origin(pencil)
    await play.click()
    await expect(cut).toContainText('재생 중')
    expect(await origin(pause)).toEqual(playAt)
    await page.keyboard.press('p')
    const palette = page.getByLabel('마우스 옆 팔레트', { exact: true })
    await expect(palette).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await expect(cut).toContainText('재생 중')
    await pause.click()
    await expect(cut).not.toContainText('재생 중')
    expect(await origin(play)).toEqual(playAt)
    expect(await origin(pencil)).toEqual(pencilAt)
    expect((await stage.readDraft()).document).toEqual(before)

    await page.locator('.ed-timeline').getByRole('button', { name: /^컷 2$/ }).click()
    await expect(page.locator('.ed-tl-cut-title')).toHaveText('편집 중인 컷 · 2')
    await button('덧칠').click()
    await expect(page.locator('.ed-layer-row').filter({ hasText: '덧칠' })).toContainText('고치는 중')
    await pencil.click()
    await button(RED).click()
    const box = (await page.locator('.ed-hit').boundingBox())!
    await page.mouse.click(box.x + box.width * 3.5 / before.width, box.y + box.height * 2.5 / before.height)
    const readCells = async () => {
      const opened = await EditorSession.open(fixture.library.root, assetId, '04-touch')
      const frame = async (frameId: string) => {
        await opened.act({ type: 'selectFrame', frameId })
        return (await opened.view()).layers.map(({ id, cells }) => [id, cells[2 * before.width + 3]])
      }
      return [await frame('f1'), await frame('f2')]
    }
    const selected = [[['body', null], [layerId, null]], [['body', null], [layerId, RED]]]
    await expect.poll(readCells).toEqual(selected)
    const saved = (await stage.readDraft()).document
    const originalBody = before.layers.find(({ id }) => id === 'body')
    expect(saved.layers.find(({ id }) => id === 'body')).toEqual(originalBody)
    expect(saved.frames).toEqual(before.frames)
    await button('단계 화면으로').click()
    await button('직접 고치기').click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    expect(await readCells()).toEqual(selected)
    expect(await origin(pencil)).toEqual(pencilAt)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
