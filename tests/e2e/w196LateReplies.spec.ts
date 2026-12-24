import { once } from 'node:events'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { type OpenRequest } from '../../src/shared/openRequest'
import { RUN_IPC, type RunView } from '../../src/shared/runs'
import { STAGE_IPC } from '../../src/shared/stages'
import { openNewAsset, openStart } from './newAsset'
import { pauseIpc, prepareTaskFixture } from './taskFixture'
import { openStage } from './w82Tabs'

const assetName = '늦은 응답 시험 재질'

const race = test.extend<{ setup: { app: ElectronApplication; page: Page; root: string; assetId: string } }>({
  setup: async ({}, use) => {
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture('늦은 응답 시험')
    let app: ElectronApplication | undefined
    try {
      const root = fixture.library.root
      const { asset } = await createKindAsset({ root, name: assetName, request: '잔디', gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 2 } } })
      app = await electron.launch(fixture.launch)
      const page = await app.firstWindow()
      await expect(page.getByRole('button', { name: assetName, exact: true })).toBeVisible()
      await use({ app, page, root, assetId: asset.meta.assetId })
    } finally {
      // Some cases leave an unsaved path or form. The fixture's library is disposable.
      const child = app?.process()
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill('SIGKILL')
        await exited
      }
      await fixture.dispose()
    }
  }
})

async function requestOpen(app: ElectronApplication, request: OpenRequest): Promise<void> {
  await app.evaluate(({ app }, open) => { app.emit('second-instance', {}, [], '', { open }) }, request)
}

async function event(app: ElectronApplication, channel: string, payload: unknown): Promise<void> {
  await app.evaluate(({ BrowserWindow }, { channel, payload }) => {
    BrowserWindow.getAllWindows()[0].webContents.send(channel, payload)
  }, { channel, payload })
}

async function afterReply(page: Page): Promise<void> {
  // Give the resumed IPC reply a turn in the renderer and let React paint its changes.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

race('an earlier stage reply leaves the current stage open', async ({ setup: { app, page } }) => {
  const first = await pauseIpc(app, STAGE_IPC.open)
  await page.getByRole('button', { name: assetName, exact: true }).click()
  await first.wait()
  await openStage(page, /^마무리/)
  const reading = page.getByText('작업본을 읽는 중', { exact: true })
  await expect(reading).toHaveCount(0)
  await first.resume()
  await afterReply(page)
  await expect(reading).toHaveCount(0, { timeout: 1000 })
})

race('the last external open request wins', async ({ setup: { app, page, root, assetId } }) => {
  const first = await pauseIpc(app, STAGE_IPC.list)
  await requestOpen(app, { library: root, screen: 'asset', assetId })
  await first.wait()
  await requestOpen(app, { library: root, screen: 'path' })
  const path = page.getByTestId('path-canvas')
  await expect(path).toBeVisible()
  await first.resume()
  await afterReply(page)
  await expect(async () => {
    // An old route can only arrive after its held reply has made a trip through the renderer.
    for (let frame = 0; frame < 8; frame++) {
      await afterReply(page)
      expect(await path.isVisible()).toBe(true)
    }
  }).toPass({ timeout: 1000 })
})

race('the last starting picture wins across paste handlers', async ({ setup: { page } }) => {
  await openNewAsset(page)
  await openStart(page)
  await page.evaluate(() => {
    const state = window as Window & { releaseFirstPicture?: () => void }
    const decode = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (source: ImageBitmapSource) => {
      if (source instanceof File && source.name === 'first.png') {
        await new Promise<void>((resolve) => { state.releaseFirstPicture = resolve })
      }
      return decode(source)
    }
  })
  async function paste(target: ReturnType<Page['locator']>, name: string, width: number): Promise<void> {
    await target.evaluate((element, { name, base64 }) => {
      const picture = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type: 'image/png' })
      const data = new DataTransfer()
      data.items.add(picture)
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    }, { name, base64: encodePng(blankImage(width, width)).toString('base64') })
  }
  await paste(page.locator('body'), 'first.png', 1)
  await expect.poll(() => page.evaluate(() => 'releaseFirstPicture' in window)).toBe(true)
  await paste(page.getByRole('group', { name: '시작할 그림 입력' }), 'second.png', 2)
  const preview = page.getByAltText('붙여넣은 시작 그림')
  const width = () => preview.evaluate((image) => (image as HTMLImageElement).naturalWidth)
  await expect.poll(width).toBe(2)
  await page.evaluate(() => (window as Window & { releaseFirstPicture?: () => void }).releaseFirstPicture?.())
  await afterReply(page)
  await expect.poll(width, { timeout: 1000 }).toBe(2)
})

race('the initial stage list keeps a stage change received while reading', async ({ setup: { app, page, root, assetId } }) => {
  const target = { root, assetId }
  const saved = await page.evaluate((target) => window.aixelStages.listStages(target), target)
  if (!saved.ok) throw new Error(saved.error)
  const stage = saved.stages.find(({ def }) => def.id === '05-material')
  if (!stage) throw new Error('재질 마무리 단계가 없습니다.')
  const route = await pauseIpc(app, STAGE_IPC.list)
  await requestOpen(app, { library: root, screen: 'asset', assetId })
  await route.wait()
  const list = await pauseIpc(app, STAGE_IPC.list, { all: true })
  await route.resume()
  await list.wait()
  const label = '목록 조회 중 바뀐 마무리 이름'
  // The app numbers a push when it sends it: later than the list being read.
  await event(app, STAGE_IPC.changed, { ...stage, order: stage.order! + 100, def: { ...stage.def, label } })
  await afterReply(page)
  await list.resume()
  await expect(page.locator('.ws-tab-name').filter({ hasText: label })).toBeVisible({ timeout: 2500 })
})

race('the initial run list keeps run changes received while reading', async ({ setup: { app, page, root, assetId } }) => {
  const list = await pauseIpc(app, RUN_IPC.assetRuns, { all: true })
  await page.getByRole('button', { name: assetName, exact: true }).click()
  await list.wait()
  await openStage(page, /^마무리/)
  const run: RunView = {
    runId: 'test-run', number: 1, target: { root, assetId, stageId: '05-material' }, task: { kind: 'stage' },
    worker: { type: 'app', job: 'script', name: '시험 실행' }, state: 'running', stopping: false, ahead: null,
    queuedAt: '2026-01-01T00:00:00Z', startedAt: '2026-01-01T00:00:00Z', endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null },
    message: null, failure: null, cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false
  }
  await event(app, RUN_IPC.changed, run)
  const running = page.getByText('실행 중', { exact: true }).first()
  await expect(running).toBeVisible()
  await list.resume()
  await afterReply(page)
  await expect(running).toBeVisible({ timeout: 1000 })
})
