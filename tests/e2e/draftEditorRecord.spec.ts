import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { sceneFieldChange } from '../../src/core/methods/scene/changes'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { openStage } from '../../src/core/stages/state'
import type { PaintChange, PaintDocument } from '../../src/shared/paint'
import { PAINT_EDITOR_IPC, PAINT_EDITOR_STAGE } from '../../src/shared/paintEditor'
import { RUN_IPC, type RunView } from '../../src/shared/runs'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { SCENE_IPC } from '../../src/shared/sceneEditor'
import draftControls from '../fixtures/draft-editor/controls.json'

const SIDE = 64
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const confirmDraft = (page: Page, kind: 'scene' | 'paint') =>
  button(page, kind === 'scene' ? '판 확정' : '배경 지우기로')
const state = (page: Page) => page.locator('.ed-state')
const paintState = (page: Page) => page.locator('.f3-paint .ws-state')
const paintNote = (page: Page) => page.locator('.f3-paint .ws-note')
const paintHistory = (page: Page, name: '되돌리기' | '다시 하기') =>
  page.locator('.ws-status').getByRole('button', { name, exact: true })

async function openEditor(kind: 'scene' | 'paint', square = false) {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-draft-record-'))
  let app: ElectronApplication | undefined
  const close = async () => {
    try { await app?.close() } finally { await rm(temp, { recursive: true, force: true }) }
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '편집기 시험')
    const scene = kind === 'scene'
    const name = scene ? '블록 모형' : '작은 등불'
    const asset = scene ? await importScene(lib, {
      name, file: join(__dirname, '..', 'fixtures', 'm9-3d', 'Kenney-character-a.glb')
    }) : (await createKindAsset({
      root: lib.root, name, request: '작은 등불', gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
        footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
        shadow: false, light: null, exitFrame: false
      } }
    })).asset
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: scene ? SCENE_STAGES.model : PAINT_EDITOR_STAGE }
    const painted = (color: string) => {
      const image = blankImage(SIDE, SIDE)
      if (square) {
        for (let y = 20; y < 44; y++) {
          for (let x = 20; x < 44; x++) setPixel(image, x, y, '#aa0000')
        }
      }
      const corner = square ? 20 : 8
      setPixel(image, corner, corner, color)
      return paintDocumentFromPng(encodePng(image), asset.blobs, '등불')
    }
    const paintStore = new StageStore<PaintDocument>(asset, PAINT_EDITOR_STAGE)
    const sceneStore = new StageStore<SceneDocument>(asset, SCENE_STAGES.model)
    if (!scene) {
      const design = new StageStore<PaintDocument>(asset, '01-design')
      await design.createDraft(await painted('#aa0000'), 'human')
      await design.commitVersion('human')
      await openStage(target)
    }
    await writeTestSettings(join(temp, 'electron'))
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await button(page, name).click()
    if (!scene) await page.getByRole('button', { name: /다듬기/ }).click()
    await button(page, scene ? '3D 모델 편집' : '2D 편집기 열기').click()
    await expect(confirmDraft(page, kind)).toBeEnabled()

    const externalEdit = async (reason: string, color = '#00bb00') => {
      if (scene) {
        const { document } = await sceneStore.readDraft()
        await sceneStore.applyEdit({ author: 'human', reason, baseHash: documentHash(document), changes: [
          sceneFieldChange(document, 'model', { ...document.model, rotation: { ...document.model.rotation, x: 30 } })
        ] })
        return
      }
      const { document } = await paintStore.readDraft()
      const before = document.layers[0]
      const after = (await painted(color)).layers[0].tiles[0].png
      const change: PaintChange = {
        type: 'paint-tiles', operation: 'brush', layerId: before.id, tiles: [{ x: 0, y: 0, before: before.tiles[0].png, after }]
      }
      await paintStore.applyEdit({ author: 'human', reason, baseHash: documentHash(document), changes: [change] })
    }
    return { app, page, target, paintStore, externalEdit, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function record(page: Page, kind: 'scene' | 'paint', step: string) {
  return {
    step, confirmation: await state(page).innerText(), run: await page.locator('.ed-run-text').innerText(),
    confirm: await confirmDraft(page, kind).isEnabled(), undo: await button(page, '되돌리기').isEnabled(),
    redo: await button(page, '다시 하기').isEnabled()
  }
}

// Hold only the next call. The renderer and later calls keep running.
async function pauseIpc(app: ElectronApplication, channel: string, before = false) {
  const release = 'draft-record:resume:' + channel
  await app.evaluate(({ ipcMain }, { channel, release, before }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get(channel)
    if (!original) throw new Error('Missing IPC handler: ' + channel)
    const hold = () => new Promise<void>((resolve) => ipcMain.once(release, () => resolve()))
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (...args: unknown[]) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, original)
      if (before) await hold()
      const reply = await original(...args)
      if (!before) await hold()
      return reply
    })
  }, { channel, release, before })
  return {
    wait: () => expect.poll(() => app.evaluate(({ ipcMain }, name) => ipcMain.listenerCount(name), release)).toBe(1),
    resume: () => app.evaluate(({ ipcMain }, name) => { ipcMain.emit(name) }, release)
  }
}

for (const kind of ['scene', 'paint'] as const) {
  test(kind + ' editor keeps the recorded draft controls and reloads a change from disk', async () => {
    const { app, page, target, paintStore, externalEdit, close } = await openEditor(kind)
    try {
      const rows = kind === 'scene' ? [await record(page, kind, '막 연 때')] : []
      if (kind === 'paint') {
        await expect(paintState(page)).toHaveText('확정한 판 없음')
        await expect(paintHistory(page, '되돌리기')).toBeDisabled()
        await expect(paintHistory(page, '다시 하기')).toBeDisabled()
      }
      const run: RunView = {
        runId: 'running-test', number: 1, target, state: 'running', task: { kind: 'stage' },
        worker: { type: 'app', job: 'script', name: '시험' }, stopping: false, ahead: null,
        queuedAt: '2026-01-01', startedAt: '2026-01-01', endedAt: null,
        progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null,
        cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false
      }
      const window = await app.browserWindow(page)
      await window.evaluate(({ webContents: renderer }, { channel, run }) => {
        renderer.send(channel, { ...run, runId: 'other-stage', number: 3, state: 'queued', target: { ...run.target, stageId: 'other' } })
        renderer.send(channel, { ...run, runId: 'newer-test', number: 2, state: 'failed' })
        renderer.send(channel, run)
      }, { channel: RUN_IPC.changed, run })
      if (kind === 'paint') {
        await expect(paintState(page)).toHaveText('AI 실행 중')
        await button(page, '도구·레이어 설정').click()
        const name = page.getByLabel('레이어 이름')
        await name.fill('불꽃')
        await name.press('Enter')
        await expect(paintHistory(page, '되돌리기')).toBeEnabled()
        await expect(paintHistory(page, '다시 하기')).toBeDisabled()
        await expect(confirmDraft(page, kind)).toBeEnabled()
        await expect(paintState(page)).toHaveText('AI 실행 중')
        await expect.poll(async () => (await paintStore.readDraft()).document.layers[0].name).toBe('불꽃')
        await button(page, '닫기').click()
        await paintHistory(page, '되돌리기').click()
        await expect(paintHistory(page, '되돌리기')).toBeDisabled()
        await expect(paintHistory(page, '다시 하기')).toBeEnabled()
        await expect(confirmDraft(page, kind)).toBeEnabled()
        await expect(paintState(page)).toHaveText('AI 실행 중')
        await expect.poll(async () => (await paintStore.readDraft()).document.layers[0].name).toBe('등불')
        expect(await paintStore.listVersions()).toEqual([])

        const reopen = async () => {
          await page.locator('.ws-tabs .ws-tab').filter({ has: page.locator('.ws-tab-name', { hasText: /^다듬기$/ }) }).click()
          await button(page, '2D 편집기 열기').click()
        }
        const hash = documentHash((await paintStore.readDraft()).document)
        await confirmDraft(page, kind).click()
        await expect.poll(() => paintStore.listVersions()).toEqual([1])
        expect((await paintStore.latestVersion())?.documentHash).toBe(hash)
        await reopen()
        await expect(paintState(page)).toHaveText('확정한 1판')
        await expect(paintHistory(page, '되돌리기')).toBeDisabled()
        await expect(paintHistory(page, '다시 하기')).toBeEnabled()
        await confirmDraft(page, kind).click()
        await reopen()
        expect(await paintStore.listVersions()).toEqual([1])

        await externalEdit('외부 수정')
        await expect(paintHistory(page, '되돌리기')).toBeEnabled()
        await expect(paintHistory(page, '다시 하기')).toBeDisabled()
        await expect(paintState(page)).toHaveText('확정한 1판')
        await expect(confirmDraft(page, kind)).toBeEnabled()
        await expect.poll(() => page.locator('.pe-canvas').evaluate((canvas: HTMLCanvasElement) =>
          [...canvas.getContext('2d')!.getImageData(8, 8, 1, 1).data])).toEqual([0, 187, 0, 255])
        return
      }

      await expect(page.locator('.ed-run-text')).toHaveText('AI 실행 중')
      await button(page, '모델 X축 회전').press('ArrowRight')
      await expect(button(page, '되돌리기')).toBeEnabled()
      await expect(state(page)).toHaveText(draftControls[1].confirmation)
      rows.push(await record(page, kind, '고친 뒤'))

      await button(page, '되돌리기').click()
      await expect(button(page, '다시 하기')).toBeEnabled()
      rows.push(await record(page, kind, '되돌린 뒤'))

      await confirmDraft(page, kind).click()
      await expect(state(page)).toHaveText('이미 확정한 판입니다.')
      rows.push(await record(page, kind, '확정한 뒤'))

      await externalEdit('외부 수정')
      await expect(confirmDraft(page, kind)).toBeEnabled()
      rows.push(await record(page, kind, '다른 곳에서 고친 뒤'))
      expect(rows).toEqual(draftControls)
    } finally {
      await close()
    }
  })
}

test('paint editor ignores undo and confirmation while the brush is held', async () => {
  const kind = 'paint'
  const { page, paintStore, close } = await openEditor(kind)
  try {
    const canvas = page.locator('.pe-canvas')
    const bounds = await canvas.boundingBox()
    if (!bounds) throw new Error('붓을 쓸 캔버스가 없습니다.')
    await canvas.click({ position: { x: bounds.width / 4, y: bounds.height / 4 } })
    await expect(paintHistory(page, '되돌리기')).toBeEnabled()
    await expect(confirmDraft(page, kind)).toBeEnabled()
    const before = await paintStore.readDraft()
    await canvas.hover({ position: { x: bounds.width * 3 / 4, y: bounds.height * 3 / 4 } })
    await page.mouse.down()
    // Keep the pointer held while sending the keyboard and button actions.
    await paintHistory(page, '되돌리기').press('Control+z')
    await confirmDraft(page, kind).evaluate((el: HTMLButtonElement) => el.click())
    await expect(confirmDraft(page, kind)).toBeEnabled()
    await page.mouse.up()
    await expect.poll(async () => (await paintStore.readDraft()).history.done.length).toBe(2)
    const after = await paintStore.readDraft()
    expect(after.history.done[0]).toBe(before.history.done[0])
    expect(documentHash(after.document)).not.toBe(documentHash(before.document))
    expect(await paintStore.listVersions()).toEqual([])
  } finally {
    await close()
  }
})

test('failed save reads the changed document while busy and keeps the save error', async () => {
  const { app, page, externalEdit, close } = await openEditor('scene')
  try {
    const act = await pauseIpc(app, SCENE_IPC.act, true)
    await button(page, '모델 X축 회전').press('ArrowRight')
    await act.wait()
    const error = '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.'
    await externalEdit('저장 중 외부 수정')
    const recovery = await pauseIpc(app, SCENE_IPC.open)
    await act.resume()
    await recovery.wait()
    await expect(state(page)).toHaveText('작업본 저장 중')
    await expect(page.locator('.sc-status')).toContainText(error)
    await recovery.resume()
    await expect(button(page, '되돌리기')).toBeEnabled()
    await expect(state(page)).toHaveText('확정한 판 없음 · 확정 가능')
    await expect(page.locator('.sc-status')).toContainText(error)
  } finally {
    await close()
  }
})

test('half-turn of an unchanged square still checks for a newer draft', async () => {
  const { page, paintStore, externalEdit, close } = await openEditor('paint', true)
  try {
    const canvas = page.locator('.pe-canvas')
    const pixel = (at: number) => canvas.evaluate((element: HTMLCanvasElement, n) =>
      [...element.getContext('2d')!.getImageData(n, n, 1, 1).data], at)
    const status = paintNote(page)
    const changed = '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.'
    await button(page, '이동·변형').click()
    await button(page, '도구·레이어 설정').click()
    const halfTurn = async () => {
      const handle = await button(page, '그림 회전').boundingBox()
      if (!handle) throw new Error('회전 손잡이가 없습니다.')
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y + 120)
      await expect(button(page, '변형 적용')).toBeEnabled()
    }

    await halfTurn()
    await externalEdit('읽는 중 바뀐 모서리')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => pixel(20)).toEqual([0, 187, 0, 255])
    await page.mouse.up()
    await expect(status).toContainText(changed)
    await expect(button(page, '변형 적용')).toBeDisabled()
    expect(await pixel(43)).toEqual([170, 0, 0, 255])
    expect((await paintStore.readDraft()).history.done).toHaveLength(1)

    await externalEdit('단색으로 복원', '#aa0000')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => pixel(20)).toEqual([170, 0, 0, 255])
    await halfTurn()
    await page.mouse.up()
    await expect(status).toBeEmpty()
    await expect(paintState(page)).toHaveText('확정한 판 없음')
    await expect(button(page, '변형 적용')).toBeDisabled()
    expect((await paintStore.readDraft()).history.done).toHaveLength(2)

    await halfTurn()
    await externalEdit('화면을 갱신하기 전에 바뀐 모서리')
    await page.mouse.up()
    await expect(status).toContainText(changed)
    await expect.poll(() => pixel(20)).toEqual([0, 187, 0, 255])
    expect((await paintStore.readDraft()).history.done).toHaveLength(3)
  } finally {
    await close()
  }
})

type BitmapProbe = { held: ImageBitmap | null; release?: () => void; keep: ImageBitmap | null; pause: boolean }
type ProbeWindow = typeof window & { bitmapProbe: BitmapProbe }

test('slow paint reads cannot replace a newer picture or leave bitmaps open after unmount', async () => {
  const { app, page, externalEdit, close } = await openEditor('paint')
  try {
    const pixel = () => page.locator('.pe-canvas').evaluate((canvas: HTMLCanvasElement) =>
      [...canvas.getContext('2d')!.getImageData(8, 8, 1, 1).data])
    await expect.poll(pixel).toEqual([170, 0, 0, 255])
    const older = await pauseIpc(app, PAINT_EDITOR_IPC.open)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await older.wait()
    await externalEdit('둘째 읽기')
    await expect.poll(pixel).toEqual([0, 187, 0, 255])
    await older.resume()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(paintNote(page)).toBeEmpty()
    await expect(paintState(page)).toHaveText('확정한 판 없음')
    expect(await pixel()).toEqual([0, 187, 0, 255])

    await page.evaluate(() => {
      const host = window as ProbeWindow
      host.bitmapProbe = { held: null, keep: null, pause: true }
      const probe = host.bitmapProbe
      const decode = window.createImageBitmap.bind(window)
      window.createImageBitmap = (async (image: ImageBitmapSource, options?: ImageBitmapOptions) => {
        const bitmap = await decode(image, options)
        if (!probe.pause) {
          probe.keep = bitmap
          return bitmap
        }
        probe.pause = false
        probe.held = bitmap
        await new Promise<void>((resolve) => { probe.release = resolve })
        return bitmap
      }) as typeof window.createImageBitmap
    })
    const heldWidth = () => page.evaluate(() => (window as ProbeWindow).bitmapProbe.held?.width)
    const releaseBitmap = () => page.evaluate(() => (window as ProbeWindow).bitmapProbe.release?.())
    await externalEdit('느린 그림 읽기', '#cccc00')
    await expect.poll(heldWidth).toBe(SIDE)
    await externalEdit('최신 그림 읽기', '#0000dd')
    await expect.poll(pixel).toEqual([0, 0, 221, 255])
    await releaseBitmap()
    await expect.poll(heldWidth).toBe(0)
    expect(await page.evaluate(() => (window as ProbeWindow).bitmapProbe.keep?.width)).toBe(SIDE)
    expect(await pixel()).toEqual([0, 0, 221, 255])

    await page.evaluate(() => { (window as ProbeWindow).bitmapProbe.pause = true })
    await externalEdit('닫기 전 읽기', '#dd00dd')
    await expect.poll(heldWidth).toBe(SIDE)
    await button(page, '라이브러리').click()
    await expect(page.locator('.pe-canvas')).toHaveCount(0)
    await releaseBitmap()
    await expect.poll(heldWidth).toBe(0)
    expect(await page.evaluate(() => (window as ProbeWindow).bitmapProbe.keep?.width)).toBe(0)
  } finally {
    await close()
  }
})
