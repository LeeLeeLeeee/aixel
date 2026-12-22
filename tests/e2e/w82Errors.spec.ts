import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createErrorStore } from '../../src/core/errorStore'
import { writeJsonAtomic } from '../../src/core/fsx'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createStyleDraft, publishStyleDraft, putStyleImages, readStyle } from '../../src/core/styles'
import { ERROR_IPC } from '../../src/shared/errors'
import type { RunView } from '../../src/shared/runs'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage } from './w82Tabs'

const frameMismatch = '견본이 참조 틀과 어긋났습니다'
const gridMixed = '견본의 칸 경계를 읽지 못했습니다'
const errorButton = (page: Page, count: number) => page.getByRole('button', { name: `오류 ${count}`, exact: true })
const errorDialog = (page: Page) => page.locator('dialog.err-dialog')
const shots = process.env.AIXEL_E2E_SHOTS

async function screenshot(page: Page, name: string): Promise<void> {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `w82-i2-${name}.png`) })
}

test('I2 · 숲길 두 원인, 원문, 문제 픽셀, 화면 이동과 발생 확인', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('오류 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '숲길', request: '숲의 좁은 길', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 47,
        upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '흙길' } } } })
    const assetId = asset.meta.assetId
    const input = blankImage(80, 56)
    for (let y = 3; y < 43; y++) for (let x = 5; x < 48; x++) setPixel(input, x, y, x < 25 ? '#5a804e' : '#bc9a71')
    const designTarget = { root, assetId, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(designTarget, [{ bytes: encodePng(input), runId: 'design', tool: 'codex' }])
    const picked = await pickCandidate(designTarget, candidate.id)
    if (!picked.draft) throw new Error('시험 시안이 없습니다.')
    await confirmStage(designTarget, picked.draft.documentHash)

    async function fail(number: number, code: 'grid-mixed' | 'frame-mismatch', located?: 'picture' | 'coordinates'): Promise<void> {
      const runId = `private-run-${number}`
      const work = join(root, 'assets', assetId, 'runs', runId, 'work')
      const at = `2026-12-16T09:${number}:00.000Z`
      const target = { root, assetId, stageId: '02-pixel' }
      const task = { kind: 'stage' } as const
      const view: RunView = {
        runId, number, target, task, worker: { type: 'app', job: 'script', name: '픽셀' }, state: 'failed',
        stopping: false, ahead: null, queuedAt: at, startedAt: at, endedAt: at,
        progress: { done: null, total: null, lastLine: '', lastLineAt: at },
        message: null, failure: { code, reason: code === 'grid-mixed' ? gridMixed : frameMismatch,
          detail: '결과 없음 · 원인 [design] 시안의 칸을 맞추지 못했습니다 · 판단 다시 검사\nENOENT "/Users/test/private input.png"' },
        cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false,
        inputs: [{ stageId: '01-design', version: 1 }]
      }
      await writeJsonAtomic(join(work, '..', 'run.json'), { version: 1, view, request: { target, task } })
      if (located) {
        await writeJsonAtomic(join(work, 'failure.json'), { code, picture: {
          bounds: { x: 9, y: 8, w: 43, h: 29 }, cells: [{ x: 12, y: 10 }, { x: 13, y: 10 }], cellCount: 6
        } })
        if (located === 'picture') await writeFile(join(work, 'input.png'), encodePng(input))
      }
    }
    for (const number of [11, 15]) await fail(number, 'grid-mixed')
    await fail(16, 'frame-mismatch', 'coordinates')
    await fail(17, 'frame-mismatch', 'picture')

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await errorButton(page, 2).click()
    const dialog = errorDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('h2')).toHaveText('오류 · 확인하지 않은 원인 묶음 2 · 발생 4')
    await expect(dialog.getByRole('button', { name: new RegExp(frameMismatch) })).toContainText('2건 새 2')
    await expect(dialog.getByRole('button', { name: new RegExp(gridMixed) })).toContainText('2건 새 2')
    await expect(dialog).toContainText('시안 1판')
    await expect(dialog).not.toContainText(/ENOENT|private-run/)
    await screenshot(page, 'list')
    await dialog.getByRole('button', { name: '원문 펼치기' }).click()
    await expect(dialog.locator('pre')).toContainText('ENOENT [경로 가림]')
    await expect(dialog.locator('pre')).not.toContainText('/Users/test')
    await dialog.getByRole('button', { name: '원문 접기' }).click()
    await expect(dialog.locator('pre')).toHaveCount(0)
    await dialog.getByRole('button', { name: /숲길 · 실행 16/ }).click()
    await expect(dialog).toContainText('그림 없음 · 위치 기록 있음')
    await expect(dialog.getByRole('button', { name: '확대해 보기' })).toHaveCount(0)
    await dialog.getByRole('button', { name: /숲길 · 실행 17/ }).click()
    await dialog.getByRole('button', { name: '확대해 보기' }).click()
    await expect(dialog.locator('h2')).toHaveText('실행 17 · 문제 자리')
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(dialog).toContainText('6 중 2 표시')
    const overlay = dialog.locator('canvas')
    const pixels = await overlay.evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d')!
      return [Array.from(context.getImageData(3, 2, 1, 1).data), Array.from(context.getImageData(0, 0, 1, 1).data)]
    })
    expect(pixels).toEqual([[255, 81, 72, 255], [0, 0, 0, 0]])
    expect((await overlay.boundingBox())?.width).toBe(43 * 4)
    const bounds = (await dialog.boundingBox())!
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(720)
    await screenshot(page, 'zoom')
    await dialog.getByRole('button', { name: /묶음 목록/ }).click()
    await expect(dialog.getByRole('button', { name: '확대해 보기' })).toBeFocused()
    await dialog.getByRole('button', { name: '그 자리 열기' }).click()
    const arrival = page.getByRole('region', { name: '실행 입력의 문제 자리' })
    await expect(arrival).toBeVisible()
    await expect(currentStage(page)).toContainText('픽셀')
    await expect(arrival.locator('canvas')).toHaveCSS('width', `${43 * 4}px`)
    await arrival.getByRole('button', { name: '작업 그림으로 돌아가기' }).click()
    await expect(arrival).toHaveCount(0)

    await page.locator('.tw-failed').getByRole('button', { name: '오류 자세히' }).click()
    await expect(dialog.locator('.err-occurrence[aria-pressed=true]')).toContainText('실행 17')
    await dialog.getByRole('button', { name: '보이는 발생 2건 확인' }).click()
    await expect(dialog.getByRole('button', { name: new RegExp(frameMismatch) })).toContainText('확인함')
    await dialog.getByRole('button', { name: new RegExp(gridMixed) }).click()
    await expect(dialog).toContainText('그림 없음 · 위치 기록 없음')
    await expect(dialog.getByRole('button', { name: '그 자리 열기' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '다른 시안 고르기' })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: '시안 다시 요청' })).toBeEnabled()
    await dialog.getByRole('button', { name: '닫기' }).click()
    await expect(errorButton(page, 1)).toBeVisible()

    // A later occurrence of the acknowledged cause makes that cause unread again.
    await fail(18, 'frame-mismatch')
    await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send(event), ERROR_IPC.changed)
    await errorButton(page, 2).click()
    await expect(dialog.getByRole('button', { name: new RegExp(frameMismatch) })).toContainText('3건 새 1')
    await dialog.getByRole('button', { name: '원문 펼치기' }).click()
    await expect(dialog.locator('pre')).toBeVisible()
    await dialog.getByRole('button', { name: '보이는 발생 1건 확인' }).click()
    await expect.poll(() => page.evaluate(async (library) => (await window.aixelErrors.list(library)).unread, root)).toBe(1)
    await expect(dialog.getByRole('button', { name: new RegExp(gridMixed), pressed: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '원문 펼치기' })).toBeVisible()
    await expect(dialog.locator('pre')).toHaveCount(0)
    await dialog.getByRole('button', { name: '시안 다시 요청' }).click()
    await expect(dialog).toHaveCount(0)
    const settings = page.getByRole('dialog', { name: '작업 값·실행' })
    await expect(settings).toBeVisible()
    await settings.getByRole('button', { name: '닫기' }).click()
    await errorButton(page, 1).click()
    await dialog.getByRole('button', { name: '시안 다시 요청' }).click()
    await expect(settings).toBeVisible()
    await expect(dialog).toHaveCount(0)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('I2 · 저장 전 화풍을 지키고 오류가 기록된 소품 판을 연다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('화풍에서 오류 판 열기')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = fixture.library
    const { asset } = await createKindAsset({ root: lib.root, name: '폭포', request: '작은 폭포', gameId: null,
      layered: { template: 'empty' }, settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 },
        tileSize: 16, heightAllowance: 0, view: 'side', light: null, exitFrame: false } } })
    const stageId = '05-prop'
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const color = '#4a8fd8'
    const picture = async (size: number) => {
      const image = blankImage(size, size)
      setPixel(image, 0, 0, color)
      const bytes = encodePng(image)
      const blob = await asset.blobs.put(bytes, 'png')
      const document: PixelDocument = {
        ...pixelDocument(size, size, [color], blob),
        layered: { version: 1, canvas: { width: size, height: size }, layers: [{
          id: 'base', base: true, name: '바탕', x: 0, y: 0, phaseMs: 0, speed: 1, blend: 'normal', prompt: '',
          body: { kind: 'still', width: size, height: size, image: { hash: blob.hash, ext: 'png' } }
        }] },
        finish: { kind: 'prop', anchor: { x: 0, y: 0 }, collision: { x: 0, y: 0, width: 1, height: 1 }, light: null }
      }
      return { bytes, document }
    }
    const first = await picture(4)
    const origin = { inputs: [], startedFrom: null }
    const draft = await stage.createDraft(first.document, 'human', origin)
    await stage.commitVersion('human')
    const place = { assetId: asset.meta.assetId, stageId, versionId: '1' }
    await createErrorStore(fixture.userData).record(lib.root, { operation: 'game:send', code: 'send-check',
      operationLabel: '게임에 보내기', raw: '보내기 검사 실패', target: { assetId: asset.meta.assetId, stageId, assetName: '폭포', stageName: '마무리' },
      location: { place } })
    await stage.replaceDraft((await picture(8)).document, 'human', origin, draft)
    await stage.commitVersion('human')
    const { draftId, revision } = await createStyleDraft(lib)
    const representativeImages = await putStyleImages(lib, { draftId }, [{ name: '물빛.png', bytes: first.bytes }])
    await publishStyleDraft(lib, draftId, { name: '물빛', description: '맑은 물',
      representativeImages, paletteRef: null, pixelization: { dithering: 'off', edgeMidtones: true, outline: { mode: 'keep' } } }, revision)

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.getByRole('tab', { name: '화풍' }).click()
    await page.getByRole('button', { name: '물빛', exact: true }).click()
    const field = page.getByLabel('화풍 이름')
    await field.fill('저장 전 물빛')
    const dialog = errorDialog(page)
    await errorButton(page, 1).click()
    const openWork = dialog.getByRole('button', { name: '작업 열기' })
    const ask = page.getByRole('alertdialog', { name: '저장하지 않은 화풍 수정' })
    await openWork.click()
    await expect(ask).toBeVisible()
    await expect(dialog).toHaveCount(1)
    await ask.getByRole('button', { name: '계속 고치기' }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '닫기' }).click()
    await expect(field).toHaveValue('저장 전 물빛')

    const paletteTab = page.getByRole('tab', { name: '팔레트', exact: true })
    await paletteTab.click()
    await expect(page.getByText('저장하지 않은 수정이 있습니다.')).toBeVisible()
    await field.fill('물빛')
    await expect(page.getByRole('button', { name: '계속 고치기' })).toHaveCount(0)
    await paletteTab.click()
    await expect(paletteTab).toHaveAttribute('aria-selected', 'true')

    await page.getByRole('tab', { name: '화풍' }).click()
    await page.getByRole('button', { name: '물빛', exact: true }).click()
    await field.fill('저장 전 물빛')
    await errorButton(page, 1).click()
    await openWork.click()
    await ask.getByRole('button', { name: '수정 버리고 나가기' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '마무리 1판' })).toBeVisible()
    const archived = page.getByRole('main').locator('img')
    await expect.poll(() => archived.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(4)
    await page.getByRole('button', { name: '작업 그림으로 돌아가기' }).click()
    await expect(page.getByRole('heading', { name: '마무리 1판' })).toHaveCount(0)
    expect(await readStyle(lib, draftId)).toMatchObject({ name: '물빛', version: 1 })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('I2 · 라이브러리를 열기 전 앱 전체 오류, 확인함과 설정', async () => {
  const fixture = await prepareTaskFixture('앱 오류 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const store = createErrorStore(fixture.userData)
    await writeTestSettings(fixture.userData)
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, AIXEL_LIBRARY: '' } })
    const page = await app.firstWindow()
    await expect(page.locator('.err-slot')).toHaveCSS('width', '84px')
    await expect(page.locator('.err-slot').getByRole('button')).toHaveCount(0)
    await store.record(null, { operation: 'python:check', operationLabel: '픽셀 도구 검사',
      code: 'python-runtime', raw: 'ENOENT /Users/test/bin/python3' })
    await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send(event), ERROR_IPC.changed)
    await errorButton(page, 1).click()
    const dialog = errorDialog(page)
    await expect(dialog.getByRole('heading', { name: '앱 전체 · 1묶음' })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Python 실행 환경을 확인할 수 없습니다' })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: /이 라이브러리/ })).toHaveCount(0)
    await dialog.getByRole('button', { name: '보이는 발생 1건 확인' }).click()
    await expect(dialog.locator('.err-group')).toContainText('확인함')
    await dialog.getByRole('button', { name: 'Python 설정에서 다시 검사' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: '설정' })).toBeVisible()
    await expect(page.getByRole('tab', { name: '그림 처리' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByLabel('Python 파일 위치')).toBeVisible()
    await page.getByRole('dialog', { name: '설정' }).getByRole('button', { name: '닫기' }).click()
    await errorButton(page, 0).click()
    await expect(dialog.locator('.err-group')).toContainText('확인함')
    await dialog.getByRole('button', { name: '닫기' }).click()
    await store.record(null, { operation: 'runs:start', operationLabel: '그림 요청',
      code: 'account-unavailable', raw: 'account unavailable' })
    await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send(event), ERROR_IPC.changed)
    await errorButton(page, 1).click()
    await dialog.getByRole('button', { name: '설정 열기' }).click()
    await expect(page.getByRole('tab', { name: 'AI 실행' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('group', { name: 'Codex', exact: true })).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
