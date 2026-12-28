import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { publishedFile, readPublishedBundle } from '../../src/core/exportBundle'
import { createLibrary, libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { STAGE_IPC } from '../../src/shared/stages'
import { basicUiParts, UI_STAGE, unpackPicture, type UiDocument } from '../../src/shared/ui'
import { openNewAsset } from './newAsset'

const COLORS = ['#101820', '#2b3a4a', '#4f6a7a', '#8fb0b8', '#e8f0e0', '#c84848', '#f0a050']

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.AIXEL_E2E_SHOTS
  if (folder) await page.screenshot({ path: join(folder, `w209-ui-${name}.png`) })
}

/** A mossy window: the basic one's outline, all in one green of its own. */
function drawnWindow(): Buffer {
  const { width, height } = basicUiParts(null).window.picture
  const image = blankImage(width, height)
  for (let i = 0; i < width * height; i++) image.data.set([0x4f, 0x6a, 0x7a, 255], i * 4)
  return encodePng(image)
}

async function start(temp: string): Promise<{ app: ElectronApplication; page: Page; lib: Library }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), 'UI 시험')
  await writeFile(join(libraryPaths.profiles(lib.root), 'lantern.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'lantern', name: '등불 길', version: 1, view: 'side', camera: 'side',
    referenceHeight: null, tileSize: null, palette: COLORS, style: null, characters: [], items: []
  }))
  await writeFile(join(temp, 'cut.png'), drawnWindow())
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(temp, tool), `#!/usr/bin/env node
require('node:fs').copyFileSync(${JSON.stringify(join(temp, 'cut.png'))}, 'out/cut-1.png')
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'one' }))
console.log(JSON.stringify({ type: 'turn.completed' }))
`, { mode: 0o755 })
  }
  const app = await electron.launch({
    args: ['.', '--user-data-dir=' + join(temp, 'user-data')], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${temp}:${process.env.PATH ?? ''}` }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 1440, height: 900 })
  return { app, page, lib }
}

const store = (asset: AssetHandle): StageStore<UiDocument> => new StageStore<UiDocument>(asset, UI_STAGE)
const saved = async (asset: AssetHandle): Promise<UiDocument> => (await store(asset).readDraft()).document

async function drag(page: Page, name: string, dx: number, dy: number): Promise<void> {
  const box = (await page.getByRole('button', { name }).boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
}

async function holdUiEditReply(app: ElectronApplication): Promise<() => Promise<void>> {
  const release = 'test:release-ui-edit'
  await app.evaluate(({ ipcMain }, { editUi, release }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const save = handlers.get(editUi)!
    const reply = new Promise<void>(resolve => ipcMain.once(release, () => {
      ipcMain.removeHandler(editUi)
      ipcMain.handle(editUi, save)
      resolve()
    }))
    ipcMain.removeHandler(editUi)
    ipcMain.handle(editUi, async (...args) => {
      const result = await save(...args)
      await reply
      return result
    })
  }, { editUi: STAGE_IPC.editUi, release })
  return () => app.evaluate(({ ipcMain }, channel) => { ipcMain.emit(channel) }, release)
}

test('UI 한 벌을 AI 없이 만들어 써 보고, 고치고, AI 그림을 받고, 확정해 보낸다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w209-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('게임 UI').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await expect(page.locator('.new-ui-part[aria-pressed="true"]')).toHaveCount(4)
      await expect(page.getByText('창, 대화 상자, 체력 막대, 단추에 말풍선과 고른 단추 표시를 더할 수 있습니다.')).toBeVisible()
      await shot(page, '1-new')
      await page.locator('.new-ui-part').filter({ hasText: '대화 상자' }).click()
      await expect(page.locator('.new-ui-part[aria-pressed="true"]')).toHaveCount(3)
      await page.keyboard.press('Meta+z')
      await expect(page.locator('.new-ui-part[aria-pressed="true"]')).toHaveCount(4)
      await button('게임 UI 만들기').click()

      // 써 보기
      const used = (part: string) => page.locator(`.ui-used[data-part="${part}"]`)
      await expect(used('window')).toBeVisible()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const first = await saved(asset)
      expect(Object.keys(first.parts).sort()).toEqual(['bar', 'button', 'dialog', 'window'])
      await shot(page, '2-try')
      const before = (await used('window').boundingBox())!
      await used('window').click()
      await drag(page, '창 늘리기', -60, 24)
      const after = (await used('window').boundingBox())!
      expect(after.width).toBeLessThan(before.width)
      expect(after.height).toBeGreaterThan(before.height)
      await used('bar').click()
      const bar = used('bar').locator('canvas')
      const pixels = () => bar.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
      await button('채움 끝').focus()
      for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft')
      await expect(bar).toHaveAttribute('aria-label', '막대 0%')
      const empty = await pixels()
      await page.keyboard.press('ArrowLeft')
      expect(await pixels()).toBe(empty)
      await page.keyboard.press('ArrowRight')
      await expect(bar).toHaveAttribute('aria-label', '막대 1%')
      expect(await pixels()).not.toBe(empty)
      await page.keyboard.press('ArrowLeft')
      for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight')
      await expect(bar).toHaveAttribute('aria-label', '막대 100%')
      const full = await pixels()
      await page.keyboard.press('ArrowRight')
      expect(await pixels()).toBe(full)
      for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft')
      await drag(page, '채움 끝', -80, 0)
      await expect(page.getByRole('img', { name: /^막대 [1-6]\d?%$/ })).toBeVisible()
      await used('button').hover()
      await expect(used('button')).toHaveAttribute('data-state', 'hover')
      await page.mouse.down()
      await expect(used('button')).toHaveAttribute('data-state', 'pressed')
      await shot(page, '3-tried')
      await page.mouse.up()
      expect(await saved(asset)).toEqual(first)

      // 모서리 선
      await used('window').dblclick({ position: { x: 60, y: 60 } })
      const line = page.getByRole('button', { name: '왼쪽 모서리 선' })
      await expect(line).toBeVisible()
      const left = first.parts.window!.slice[0]
      await shot(page, '4-lines')
      const zoom = (await page.locator('.ui-sheet').boundingBox())!.width / first.parts.window!.picture.width
      await drag(page, '왼쪽 모서리 선', zoom * 2, 0)
      await expect.poll(async () => (await saved(asset)).parts.window!.slice[0]).toBe(left + 2)
      await page.keyboard.press('Meta+z')
      await expect.poll(async () => (await saved(asset)).parts.window!.slice[0]).toBe(left)

      // 연필
      await button('연필').click()
      await button(COLORS[5]).click()
      const sheet = (await page.locator('.ui-sheet').boundingBox())!
      await page.mouse.move(sheet.x + zoom * 5.5, sheet.y + zoom * 5.5)
      await page.mouse.down()
      await page.mouse.move(sheet.x + zoom * 9.5, sheet.y + zoom * 5.5, { steps: 5 })
      await page.mouse.up()
      const width = first.parts.window!.picture.width
      await expect.poll(async () => unpackPicture((await saved(asset)).parts.window!.picture).cells.slice(5 * width + 5, 5 * width + 10)).toEqual(Array(5).fill(COLORS[5]))
      await shot(page, '5-pencil')
      await button('되돌리기').click()
      await expect.poll(async () => (await saved(asset)).parts).toEqual(first.parts)

      // 빼고 되돌리기
      await button('대화 상자 빼기').click()
      await expect.poll(async () => (await saved(asset)).parts.dialog).toBeUndefined()
      await button('되돌리기').click()
      await expect.poll(async () => (await saved(asset)).parts).toEqual(first.parts)

      // AI
      await page.locator('.ui-part-pick').filter({ hasText: '창' }).click()
      await button('AI에게 요청').click()
      await page.getByRole('textbox', { name: '요청 글' }).fill('이끼 낀 돌로')
      await shot(page, '6-ask')
      await page.locator('.ui-ask').getByRole('button', { name: /^창 그리기/ }).click()
      await expect(button('AI 그림 쓰기')).toBeEnabled({ timeout: 30_000 })
      expect((await saved(asset)).parts).toEqual(first.parts)
      await shot(page, '7-ai')
      await button('지금 그림').click()
      await expect(button('지금 그림')).toHaveAttribute('aria-pressed', 'true')
      await button('AI 그림 쓰기').click()
      await expect.poll(async () => (await saved(asset)).parts.window!.picture.colors).toEqual([COLORS[2]])
      expect((await saved(asset)).parts.button).toEqual(first.parts.button)

      await button('판으로 확정').click()
      await button('게임에 보내기').click()
      await page.locator('.ui-send').getByRole('button', { name: '보내기', exact: true }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      await expect(page.locator('.ui-send').getByRole('status')).toContainText('「방」에서 「게임 화면」을 열고')
      await shot(page, '8-sent')
      const bundle = (await readPublishedBundle(asset))!
      expect(bundle.exportJson).toMatchObject({ kind: 'ui', version: 2, motions: {} })
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toMatchObject({ version: 1, kind: 'ui', palette: { colors: COLORS } })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('모서리 저장 답을 받기 전에 두 번 누른 되돌리기가 두 편집을 되돌린다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w211-undo-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      await openNewAsset(page)
      await page.getByRole('button', { name: '게임 UI', exact: true }).click()
      await page.getByRole('button', { name: '게임 UI 만들기' }).click()
      await page.locator('.ui-used[data-part="window"]').dblclick()
      const line = page.getByRole('button', { name: '왼쪽 모서리 선' })
      const undo = page.getByRole('button', { name: '되돌리기', exact: true })
      await expect(line).toBeVisible()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const first = (await saved(asset)).parts.window!
      const zoom = (await page.locator('.ui-sheet').boundingBox())!.width / first.picture.width
      const left = async () => (await saved(asset)).parts.window!.slice[0]
      await drag(page, '왼쪽 모서리 선', zoom, 0)
      await expect(undo).toBeEnabled()
      await expect.poll(left).toBe(first.slice[0] + 1)
      await expect(page.getByRole('button', { name: '판으로 확정', exact: true })).toBeEnabled()

      const release = await holdUiEditReply(app)
      try {
        await drag(page, '왼쪽 모서리 선', zoom, 0)
        await expect.poll(left).toBe(first.slice[0] + 2)
        await page.keyboard.press('Meta+z')
        await page.keyboard.press('Meta+z')
        expect(await left()).toBe(first.slice[0] + 2)
      } finally {
        await release()
      }
      await expect.poll(left).toBe(first.slice[0])
      await expect(page.getByRole('button', { name: '다시 하기', exact: true })).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('막대와 단추를 그림 위에서 고치고, 빈 판을 더하고, AI가 실패해도 그대로이며, 라이브러리에서 다시 연다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w209-parts-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const part = (name: string) => page.getByRole('region', { name: '부분' }).getByRole('group', { name, exact: true })
      await openNewAsset(page)
      await button('게임 UI').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await page.locator('.new-ui-part').filter({ hasText: '창' }).click()
      await button('게임 UI 만들기').click()
      await expect(page.locator('.ui-used')).toHaveCount(3)
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const first = await saved(asset)

      // 막대: 높이 늘리기는 써 보기에서만, 채움 자리는 그림 위의 선으로
      await page.locator('.ui-used[data-part="bar"]').click()
      const low = (await page.locator('.ui-used[data-part="bar"]').boundingBox())!.height
      await drag(page, '막대 늘리기', 0, 24)
      expect((await page.locator('.ui-used[data-part="bar"]').boundingBox())!.height).toBeGreaterThan(low)
      await shot(page, '9-bar-high')
      await button('모서리 선 끌기').click()
      await button('채움 자리').click()
      const { inset, frame } = first.parts.bar!
      const zoom = (await page.locator('.ui-sheet').boundingBox())!.width / frame.picture.width
      await drag(page, '왼쪽 채움 자리 선', zoom, 0)
      await expect.poll(async () => (await saved(asset)).parts.bar!.inset[0]).toBe(inset[0] + 1)
      await shot(page, '10-inset')
      await expect(button('판으로 확정')).toBeEnabled()
      const release = await holdUiEditReply(app)
      const size = first.parts.button!.normal
      try {
        await page.getByRole('button', { name: '왼쪽 채움 자리 선' }).focus()
        await page.keyboard.press('ArrowLeft')
        await expect.poll(async () => (await saved(asset)).parts.bar!.inset[0]).toBe(inset[0])

        // 앞 저장의 답을 받기 전에도 세 그림의 크기가 함께 바뀐다.
        await part('단추').getByRole('button', { name: /단추/ }).first().click()
        const sheet = page.locator('.ui-sheet')
        const handle = button('그림 크기')
        await expect.poll(async () => (await sheet.boundingBox())?.width ?? 0).toBeGreaterThan(size.width * 2)
        const normalWidth = (await sheet.boundingBox())!.width

        // 새 그림은 크기 감지의 첫 콜백 전에도 끌 수 있어야 한다.
        await page.evaluate(() => {
          const Observer = window.ResizeObserver
          const ready = new Promise<void>(resolve => {
            window.addEventListener('test:resume-editor-resize', () => {
              window.ResizeObserver = Observer
              resolve()
            }, { once: true })
          })
          window.ResizeObserver = class extends Observer {
            constructor(callback: ResizeObserverCallback) {
              super((entries, observer) => {
                if (entries.some(({ target }) => target.matches('.ui-editor'))) {
                  void ready.then(() => callback(entries, observer))
                  return
                }
                callback(entries, observer)
              })
            }
          }
        })
        try {
          await button('누름').click()
          expect((await sheet.boundingBox())!.width).toBe(normalWidth)
          await drag(page, '그림 크기', normalWidth / size.width * 2, 0)
          await expect(handle).toHaveAttribute('title', new RegExp(` · ${size.width + 2}×`))
        } finally {
          await page.evaluate(() => { window.dispatchEvent(new Event('test:resume-editor-resize')) })
        }
        await handle.press('ArrowRight')
        await expect(handle).toHaveAttribute('title', new RegExp(` · ${size.width + 3}×`))
        await expect(page.locator('.ui-used[data-part="button"]')).toHaveAttribute('data-state', 'pressed')
        await shot(page, '11-button')
        const zoom = (await page.locator('.ui-sheet').boundingBox())!.width / (size.width + 3)
        await button('지우개').click()
        await page.locator('.ui-sheet .ui-paint').click({ position: { x: zoom * 8.5, y: zoom * 5.5 } })
        await part('창').getByRole('button', { name: '빈 판' }).click()
      } finally {
        await release()
      }
      await expect.poll(async () => { const { normal, hover, pressed } = (await saved(asset)).parts.button!; return [normal.width, hover.width, pressed.width] }).toEqual(Array(3).fill(size.width + 3))
      expect(unpackPicture(first.parts.button!.pressed).cells[5 * size.width + 8]).not.toBeNull()
      await expect.poll(async () => {
        const picture = (await saved(asset)).parts.button!.pressed
        return unpackPicture(picture).cells[5 * picture.width + 8]
      }).toBeNull()

      // 없는 창을 빈 판으로
      await expect.poll(async () => (await saved(asset)).parts.window?.picture.width).toBeGreaterThan(0)
      await shot(page, '12-blank')

      const before = (await saved(asset)).parts
      for (const tool of ['codex', 'claude', 'agy']) await writeFile(join(temp, tool), '#!/bin/sh\necho 고장 >&2\nexit 3\n', { mode: 0o755 })
      await button('AI에게 요청').click()
      await page.getByRole('textbox', { name: '요청 글' }).fill('이끼 낀 돌로')
      await page.locator('.ui-ask').getByRole('button', { name: /^창 그리기/ }).click()
      await expect(page.getByText('AI 요청 실패')).toBeVisible({ timeout: 30_000 })
      await shot(page, '13-failed')
      expect((await saved(asset)).parts).toEqual(before)

      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      const row = page.getByText('게임 UI 1', { exact: true }).first()
      await expect(row).toBeVisible()
      await shot(page, '14-library')
      await row.click()
      await expect(page.locator('.ui-used')).toHaveCount(4)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('부분 빼기 답을 받기 전에도 단추 그림 크기를 끌 수 있다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w211-drag-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await openNewAsset(page)
      await button('게임 UI').click()
      await button('게임 UI 만들기').click()
      await page.locator('.ui-used[data-part="button"]').dblclick()
      await expect(button('그림 크기')).toBeVisible()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const width = (await saved(asset)).parts.button!.normal.width
      const zoom = (await page.locator('.ui-sheet').boundingBox())!.width / width

      const release = await holdUiEditReply(app)
      try {
        await button('대화 상자 빼기').click()
        await expect.poll(async () => (await saved(asset)).parts.dialog).toBeUndefined()
        await drag(page, '그림 크기', zoom * 2, 0)
        await expect(button('그림 크기')).toHaveAttribute('title', new RegExp(` · ${width + 2}×`))
        expect((await saved(asset)).parts.button!.normal.width).toBe(width)
      } finally {
        await release()
      }
      await expect.poll(async () => (await saved(asset)).parts.button!.normal.width).toBe(width + 2)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('말풍선과 고른 단추 표시를 더한 한 벌은 받는 쪽이 읽을 수 있을 때만 보낸다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w284-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })
      await openNewAsset(page)
      await button('게임 UI').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await page.locator('.new-ui-part[data-part=bubble]').click()
      await page.locator('.new-ui-part[data-part=pointer]').click()
      await shot(page, '3-new')
      await button('게임 UI 만들기').click()
      const used = (part: string) => page.locator(`.ui-used[data-part="${part}"]`)
      await expect(used('bubble')).toBeVisible()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      await shot(page, '3-kit')
      await used('bubble').dblclick()
      await button('꼬리').click()
      await expect(page.locator('.ui-line')).toHaveCount(0)
      await shot(page, '3-tail')
      await button('써 보기').click()
      await used('pointer').dblclick()
      await expect(page.locator('.ui-line')).toHaveCount(0)
      await shot(page, '3-pointer')
      await button('판으로 확정').click()
      await button('게임에 보내기').click()
      const send = page.locator('.ui-send').getByRole('button', { name: '보내기', exact: true })
      await send.click()
      await expect(page.locator('.ui-send [role=alert]')).toContainText('최신 게임 앱')
      const path = join(libraryPaths.profiles(lib.root), 'lantern.json')
      await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), uiExtras: true }))
      await send.click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString()).parts).toMatchObject({
        bubble: { file: 'bubble.png', tail: { file: 'bubble-tail.png' } }, pointer: { file: 'pointer.png' }
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('한 그림만 되돌리면 그 탭을 열고 세 그림을 함께 되돌리면 지금 탭을 둔다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-ui-history-'))
  try {
    const { app, page, lib } = await start(temp)
    try {
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const open = (part: string) => page.locator('.ui-part-pick').filter({ hasText: part }).dblclick()
      await openNewAsset(page)
      await button('게임 UI').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await page.locator('.new-ui-part').filter({ hasText: '말풍선' }).click()
      await button('게임 UI 만들기').click()
      await expect(page.locator('.ui-used[data-part="button"]')).toBeVisible()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      for (const [part, tab, other] of [['단추', '올림', '보통'], ['막대', '채움', '틀'], ['말풍선', '꼬리', '몸통']]) {
        await open(part)
        await button(tab).click()
        await button('연필').click()
        await button(COLORS[6]).click()
        const before = await saved(asset)
        await page.locator('.ui-sheet').click()
        await expect.poll(() => saved(asset)).not.toEqual(before)
        const after = await saved(asset)
        await button(other).click()
        await page.keyboard.press('Meta+z')
        await expect.poll(() => saved(asset)).toEqual(before)
        await shot(page, part + '-undo')
        await expect(button(tab)).toHaveAttribute('aria-pressed', 'true')
        await open('창')
        await button('다시 하기').click()
        await expect.poll(() => saved(asset)).toEqual(after)
        await expect(button(tab)).toHaveAttribute('aria-pressed', 'true')
        await shot(page, part + '-redo')
      }
      await open('단추')
      await button('모서리 선 끌기').click()
      const before = await saved(asset)
      await drag(page, '그림 크기', 32, 0)
      await expect.poll(() => saved(asset)).not.toEqual(before)
      await button('누름').click()
      await button('되돌리기').click()
      await expect.poll(() => saved(asset)).toEqual(before)
      await expect(button('누름')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('단추 3장 되돌림')).toBeVisible()
      await shot(page, 'several')
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
