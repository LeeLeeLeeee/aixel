import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths, type Library } from '../../src/core/library'
import { createPalette, listPalettes, savePalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { createStyleDraft, listStyleDrafts, listStyles, listStyleTests, publishStyleDraft, putStyleImages, readStyle, recordStyleTest, saveStyleDraft } from '../../src/core/styles'
import { PALETTE_IPC } from '../../src/shared/palettes'
import { STYLE_IPC, STYLE_RUN_IPC, type InferredStyleFields, type StyleInferenceCancelInput, type StyleInferenceInput, type StyleInferenceReply,
  type StyleReply, type StyleTarget, type StyleTestRequest, type StyleTestResult } from '../../src/shared/styles'
import { button, expectHitHeight, lnFixture, tab } from './w74LnFixture'

const inferred: InferredStyleFields = {
  description: '선과 면을 또렷하게 그린다.',
  pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
}

function png(size: number, color: string) {
  const image = blankImage(size, size)
  setPixel(image, 0, 0, color)
  return encodePng(image)
}

async function installFake(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }, { cancelInfer, infer, test }) => {
    let inference: StyleInferenceInput | undefined
    let cancel: StyleInferenceCancelInput | undefined
    let request: StyleTestRequest | undefined
    ipcMain.on('w79:b:read-infer', (_event, reply: (input: StyleInferenceInput | undefined) => void) => reply(inference))
    ipcMain.on('w79:b:read-cancel', (_event, reply: (input: StyleInferenceCancelInput | undefined) => void) => reply(cancel))
    ipcMain.on('w79:b:read-test', (_event, reply: (input: StyleTestRequest | undefined) => void) => reply(request))
    ipcMain.removeHandler(infer)
    ipcMain.handle(infer, (_event, input: StyleInferenceInput) => {
      inference = input
      return new Promise((resolve) => ipcMain.once('w79:b:finish-infer', (_event, reply) => {
        inference = undefined
        resolve(reply)
      }))
    })
    ipcMain.removeHandler(cancelInfer)
    ipcMain.handle(cancelInfer, (_event, input: StyleInferenceCancelInput) => {
      cancel = input
      return new Promise((resolve) => ipcMain.once('w79:b:finish-cancel', () => {
        resolve({ ok: true, value: undefined })
      }))
    })
    ipcMain.removeHandler(test)
    ipcMain.handle(test, (_event, input: StyleTestRequest) => {
      request = input
      return new Promise((resolve) => ipcMain.once('w79:b:finish-test', (_event, reply) => {
        request = undefined
        resolve(reply)
      }))
    })
  }, STYLE_RUN_IPC)
}

async function finishInference(app: ElectronApplication, reply: StyleInferenceReply) {
  expect(await app.evaluate(({ ipcMain }, result) => ipcMain.emit('w79:b:finish-infer', null, result), reply)).toBe(true)
}

async function finishTest(app: ElectronApplication, reply: StyleReply<StyleTestResult>) {
  expect(await app.evaluate(({ ipcMain }, result) => ipcMain.emit('w79:b:finish-test', null, result), reply)).toBe(true)
}

async function requestInference(page: Page, app: ElectronApplication, label: string) {
  await button(page, label).click()
  await expect(page.getByRole('tabpanel', { name: /화풍 기준|시험 그림/ }).getByText(/^초안 채우는 중 · \d+초$/)).toBeVisible()
  let request: StyleInferenceInput | undefined
  await expect.poll(async () => {
    request = await app.evaluate(({ ipcMain }) => {
      let input: StyleInferenceInput | undefined
      ipcMain.emit('w79:b:read-infer', null, (current: StyleInferenceInput | undefined) => { input = current })
      return input
    })
    return request?.images.length
  }).toBe(3)
  expect(request?.runId).toBeTruthy()
  return request!
}

async function requestTest(page: Page, app: ElectronApplication, label = '시험 그림 요청') {
  await button(page, label).click()
  await expect(page.getByRole('region', { name: '시험 그림', exact: true })).toHaveAttribute('aria-busy', 'true')
  let request: StyleTestRequest | undefined
  await expect.poll(async () => {
    request = await app.evaluate(({ ipcMain }) => {
      let input: StyleTestRequest | undefined
      ipcMain.emit('w79:b:read-test', null, (request: StyleTestRequest | undefined) => { input = request })
      return input
    })
    return request?.subject
  }).toBeTruthy()
  if (!request) throw new Error('시험 그림 요청이 도착하지 않았습니다.')
  return request
}

async function saveTest(lib: Library, request: StyleTestRequest, color: string, fit = true) {
  const { target, subject, version, edit } = request
  const [image, fitted] = await putStyleImages(lib, target, [
    { bytes: png(128, color), name: '시험 원본.png' },
    { bytes: png(64, color), name: '게임 크기.png' }
  ])
  return recordStyleTest(lib, target, {
    subject, version, edit, image,
    quickFit: fit ? { state: 'ready', image: fitted } : { state: 'failed', error: '격자 없음' }
  })
}

async function setPictures(app: ElectronApplication, paths: string[]) {
  await app.evaluate(({ dialog, clipboard, ClipboardItem }, filePaths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
    clipboard.read = async () => [new ClipboardItem({ 'text/plain': '그림 없는 글자' })]
  }, paths)
}

test('대표 그림 3장으로 초안을 채우고 시험한 뒤 새 판과 사용처를 다시 읽는다', async () => {
  const fixture = await lnFixture('화풍 보관')
  try {
    const lib = fixture.library
    const palette = await createPalette(lib, '밤의 먹색')
    const files = await Promise.all(['#121212', '#aa0000', '#00aa00'].map(async (color, i) => {
      const path = join(fixture.dir, `그림 ${i + 1}.png`)
      await writeFile(path, png(i + 2, color))
      return path
    }))
    const { assetId } = await importPicture(lib, files[0], { name: '종지기', palette: ['#121212'] })
    await fixture.run(async (page, app) => {
      await installFake(app)
      const library = page.getByRole('region', { name: '화풍 목록' })
      const reps = page.getByRole('region', { name: '대표 그림', exact: true })
      const fields = page.getByRole('region', { name: '고를 값' })
      const panel = page.getByRole('region', { name: '시험 그림', exact: true })
      const history = panel.getByLabel('시험 그림 기록')
      await tab(page, '화풍').click()
      await expect(library.getByText('화풍 없음', { exact: true })).toBeVisible()
      await button(page, '새 화풍').click()
      const fill = button(page, '초안 채우기')
      await expectHitHeight(fill)
      await expect(fill).toBeDisabled()
      await setPictures(app, files.slice(0, 2))
      await button(page, '파일 고르기').click()
      await expect(reps.getByRole('img')).toHaveCount(2)
      await expect(fill).toBeDisabled()
      await button(page, '붙여넣기 ⌘V').click()
      await expect(reps.getByText('클립보드에 그림 없음')).toBeVisible()
      await expect(reps.getByRole('img')).toHaveCount(2)
      await setPictures(app, [files[0]])
      await button(page, '파일 고르기').click()
      await expect(reps.getByRole('img')).toHaveCount(3)
      await expect(fill).toBeDisabled()
      await expect(page.locator('footer').getByText('서로 다른 그림 3장부터')).toBeVisible()
      await button(page, '그림 1.png 빼기').first().click()
      await setPictures(app, files.slice(2))
      await button(page, '파일 고르기').click()
      await expect(reps.getByRole('img')).toHaveCount(3)
      await expect(reps.getByRole('status')).toBeEmpty()
      await reps.focus()
      await reps.evaluate((section) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', '그림 없는 붙여넣기')
        section.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }))
      })
      await expect(reps.getByRole('status')).toHaveText('클립보드에 그림 없음')
      await expect(reps.getByRole('img')).toHaveCount(3)
      await app.evaluate(({ dialog, ipcMain }, filePath) => {
        dialog.showOpenDialog = () => new Promise((resolve) => {
          ipcMain.once('w79:b:finish-pick', () => resolve({ canceled: false, filePaths: [filePath] }))
        })
      }, files[2])
      await button(page, '파일 고르기').click()
      await expect(fill).toBeDisabled()
      await expect(button(page, '화풍')).toBeDisabled()
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('w79:b:finish-pick'))).toBe(1)
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:finish-pick', null))
      await expect(reps.getByRole('img')).toHaveCount(4)
      await button(page, '그림 3.png 빼기').last().click()
      const canceled = await requestInference(page, app, '초안 채우기')
      await expect(fields.getByText(/^초안 채우는 중 · [1-9]\d*초$/)).toBeVisible()
      await button(page, '그만두기').click()
      await expect(fields.getByText('초안 채우기 그만두는 중', { exact: true })).toBeVisible()
      await expect(button(page, '화풍')).toBeDisabled()
      await expect.poll(() => app.evaluate(({ ipcMain }) => {
        let input: StyleInferenceCancelInput | undefined
        ipcMain.emit('w79:b:read-cancel', null, (current: StyleInferenceCancelInput | undefined) => { input = current })
        return input
      })).toEqual({ root: canceled.root, target: canceled.target, runId: canceled.runId })
      await finishInference(app, { ok: false, canceled: true, error: '중단된 시험 추론' })
      await expect(button(page, '그만두기')).toBeDisabled()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:finish-cancel', null))
      await expect(fields.getByText('초안 채우기 그만둠', { exact: true })).toBeVisible()
      await expect(fields.getByText('중단된 시험 추론')).toHaveCount(0)
      const retried = await requestInference(page, app, '다시 시도')
      expect(retried.runId).not.toBe(canceled.runId)
      await expect(page.getByLabel('화풍 이름')).toBeDisabled()
      await expect(panel).toBeHidden()
      await tab(page, '시험 그림').click()
      await expect(button(page, '시험 그림 요청')).toBeDisabled()
      await finishInference(app, { ok: false, error: '초안 응답 실패' })
      const testing = page.getByRole('tabpanel', { name: '시험 그림' })
      await expect(testing.getByText('초안 채우지 못함', { exact: true })).toBeVisible()
      await testing.getByText('오류 상세', { exact: true }).click()
      await expect(testing.getByText('초안 응답 실패')).toBeVisible()
      await expect(button(page, '다시 시도')).toBeEnabled()
      await tab(page, '화풍 기준').click()
      await expect(fields.getByText('초안 채우지 못함', { exact: true })).toBeVisible()
      await expect(reps.getByRole('img')).toHaveCount(3)
      await tab(page, '시험 그림').click()
      await requestInference(page, app, '다시 시도')
      await tab(page, '화풍 기준').click()
      await finishInference(app, { ok: true, value: inferred })
      await expect(fields.getByRole('heading', { name: '픽셀화', exact: true })).toBeVisible()
      await expect(fields.getByRole('heading', { name: '그림', exact: true })).toHaveCount(0)
      await expect(page.getByLabel('화풍 이름')).toHaveValue('')
      await expect(fields.getByText('AI 초안').first()).toBeVisible()
      await tab(page, '시험 그림').click()
      await expect(panel.getByText('화풍 이름 필요', { exact: true })).toBeVisible()
      await expect(button(page, '시험 그림 요청')).toBeDisabled()

      await tab(page, '화풍 기준').click()
      await page.getByLabel('화풍 이름').fill('먹선')
      await tab(page, '시험 그림').click()
      await page.getByLabel('그릴 대상').fill('옆모습 여행자')
      const first = await requestTest(page, app)
      expect(first).toMatchObject({ version: null, subject: '옆모습 여행자', edit: { pixelization: inferred.pixelization, representativeImages: expect.any(Array) } })
      await tab(page, '화풍 기준').click()
      const base = await saveTest(lib, first, '#150011')
      await expect(page.getByLabel('화풍 이름')).toHaveValue('먹선')
      await expect(panel).toBeHidden()
      await tab(page, '시험 그림').click()
      await expect(panel).toHaveAttribute('aria-busy', 'true')
      await finishTest(app, { ok: true, value: base })
      await expect(history.getByRole('button', { name: '시험 1 · 고친 값' })).toBeVisible()
      const fit = panel.getByRole('img', { name: '게임 크기 그림' })
      await expect(fit).toBeVisible()
      expect(await fit.evaluate((image) => [(image as HTMLImageElement).naturalWidth, (image as HTMLImageElement).naturalHeight])).toEqual([64, 64])
      await expect(panel.getByText('64×64 · 그림 끝')).toBeVisible()

      await button(page, '화풍').click()
      await button(page, '먹선 · 대표 그림 3장 · 이어서').click()
      await expect(fields.getByText('AI 초안').first()).toBeVisible()
      await tab(page, '시험 그림').click()
      await expect(history.getByRole('button', { name: '시험 1 · 고친 값' })).toBeVisible()
      await expect(page.getByLabel('그릴 대상')).toHaveValue('옆모습 여행자')
      await tab(page, '화풍 기준').click()
      await page.getByLabel('어울리는 팔레트').selectOption({ label: '밤의 먹색 1판 · 2색' })
      await fields.getByRole('group', { name: '외곽선', exact: true }).getByRole('button', { name: '없음', exact: true }).click()
      await expect(fields.getByText('고침', { exact: true })).toHaveCount(2)
      await tab(page, '시험 그림').click()
      const failed = await requestTest(page, app)
      expect(failed.edit.pixelization.outline.mode).toBe('none')
      expect(failed.edit.paletteRef).toEqual({ paletteId: palette.paletteId, version: 1 })
      await finishTest(app, { ok: false, error: '그림 생성 실패' })
      await expect(panel.getByRole('status').filter({ hasText: '시험 그림 그리지 못함' })).toBeVisible()
      await expect(history.getByRole('button')).toHaveCount(1)
      const second = await requestTest(page, app, '다시 요청')
      const unfitted = await saveTest(lib, second, '#003366', false)
      await finishTest(app, { ok: true, value: unfitted })
      await expect(panel.getByRole('img', { name: '시험 그림 원본' })).toBeVisible()
      await expect(panel.getByText('64×64 · 그리지 못함')).toBeVisible()
      await expect(panel.getByText('외곽선 그대로 → 없음')).toBeVisible()
      await savePalette(lib, palette.paletteId, { name: '새 먹색', colors: ['#000000', '#666666', '#ffffff'] })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await tab(page, '화풍 기준').click()
      await page.getByLabel('어울리는 팔레트').selectOption({ label: '새 먹색 2판 · 3색' })
      await tab(page, '시험 그림').click()
      await panel.getByText('당시 값', { exact: true }).click()
      await expect(panel.getByText('밤의 먹색 1판 · 2색')).toBeVisible()
      const outlineRow = panel.locator('dl > div').filter({ has: page.getByText('외곽선', { exact: true }) })
      await expect(outlineRow.locator('dd')).toHaveText('없음')
      await button(page, '대표 그림으로 더하기').click()
      await expect(tab(page, '화풍 기준')).toHaveAttribute('aria-selected', 'true')
      await expect(reps.getByRole('img')).toHaveCount(4)
      await tab(page, '시험 그림').click()
      await expect(panel.getByText('더함 · 대표 그림 4')).toBeVisible()

      await button(page, '저장 · 1판').click()
      await expect(page.getByText('1판 저장됨')).toBeVisible()
      const [style] = (await listStyles(lib)).styles
      const ref = { styleId: style.styleId, version: 1 }
      expect(style.representativeImages).toHaveLength(4)
      expect(await listStyleDrafts(lib)).toHaveLength(0)
      await expect(history.getByRole('button', { name: '시험 2 · 저장 안 한 값' })).toBeVisible()
      await history.getByRole('button', { name: '시험 1 · 저장 안 한 값' }).click()
      const remove = button(page, '기록 지우기')
      await Promise.all([
        page.waitForEvent('dialog').then(async (dialog) => {
          await dialog.dismiss()
          expect(dialog.message()).toBe('시험 1 · 저장 안 한 값 기록을 지울까요?')
        }),
        remove.click()
      ])
      await expect(history.getByRole('button')).toHaveCount(2)
      page.once('dialog', (dialog) => void dialog.accept())
      await remove.click()
      await expect(history.getByRole('button')).toHaveCount(1)
      await tab(page, '화풍 기준').click()
      await page.getByLabel('설명 글').fill('검은 선과 납작한 면')
      await tab(page, '시험 그림').click()
      const third = await requestTest(page, app)
      expect(third).toMatchObject({ version: null, edit: { description: '검은 선과 납작한 면' } })
      await finishTest(app, { ok: true, value: await saveTest(lib, third, '#006655') })
      await expect(history.getByRole('button', { name: '시험 3 · 고친 값' })).toBeVisible()
      await button(page, '새 판 저장 · 2판').click()
      await expect(page.getByText('2판 저장됨')).toBeVisible()
      await expect(history.getByRole('button', { name: '시험 3 · 2판' })).toBeVisible()
      await expect(panel.getByText('시험 3 · 2판 값', { exact: true })).toBeVisible()
      expect(await readStyle(lib, ref.styleId, 1)).toMatchObject({ description: inferred.description })
      expect(await listStyleTests(lib, ref)).toMatchObject([
        { number: 2, quickFit: { state: 'failed' } }, { number: 3, version: null }
      ])
      await tab(page, '화풍 기준').click()
      await page.getByLabel('설명 글').fill('굵은 선과 납작한 면')
      await button(page, '새 판 저장 · 3판').click()
      await expect(page.getByText('3판 저장됨')).toBeVisible()
      await page.getByLabel('설명 글').fill('버릴 수정')
      await button(page, '라이브러리').click()
      await expect(page.getByText('저장하지 않은 수정이 있습니다.')).toBeVisible()
      await button(page, '계속 고치기').click()
      await expect(page.getByLabel('설명 글')).toHaveValue('버릴 수정')
      await button(page, '화풍').click()
      await button(page, '수정 버리고 나가기').click()
      await button(page, '먹선').click()
      await expect(page.getByLabel('설명 글')).toHaveValue('굵은 선과 납작한 면')
      await tab(page, '시험 그림').click()
      await expect(history.getByRole('button', { name: '시험 3 · 2판' })).toBeVisible()
      await button(page, '화풍').click()

      const latest = await readStyle(lib, ref.styleId)
      for (let i = 0; i < 20; i++) {
        await recordStyleTest(lib, ref, {
          subject: `기록 속 대상 ${i}`, version: latest.version, edit: latest, image: base.image, quickFit: base.quickFit
        })
      }
      await writeJsonAtomic(join(libraryPaths.asset(lib.root, assetId), 'kind-request.json'), { styleRef: ref })
      await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-a.json'), {
        schemaVersion: 1, gameId: 'game-a', name: '종탑', version: 1, view: 'side', tileSize: null, palette: null, style: null,
        styleRef: ref, referenceHeight: null, characters: [], items: []
      })
      await button(page, '먹선 지우기').click()
      await expect(library.getByText(/지울 수 없음 · 쓰는 에셋 1 · 게임 1 · 종탑/)).toBeVisible()
      await button(page, '쓰는 에셋 보기').click()
      const usage = page.getByRole('region', { name: '이 화풍을 쓰는 에셋' })
      await expect(usage.getByText('종탑', { exact: true })).toBeVisible()
      await expect(usage.getByText('종지기', { exact: true })).toBeVisible()
      await expect(button(page, '화풍 지우기')).toBeDisabled()
      await tab(page, '시험 그림').click()
      await expect(history.getByRole('button')).toHaveCount(20)
      await expect(history.getByRole('button', { name: '시험 4 · 3판' })).toBeVisible()
      await expect(history.getByRole('button', { name: '시험 2 · 저장 안 한 값' })).toHaveCount(0)
      await tab(page, '화풍 기준').click()
      await expect(page.getByLabel('설명 글')).toHaveValue('굵은 선과 납작한 면')

      await button(page, '화풍').click()
      await button(page, '새 화풍').click()
      await setPictures(app, files.slice(0, 1))
      await button(page, '파일 고르기').click()
      await expect(reps.getByRole('img')).toHaveCount(1)
      await button(page, '화풍').click()
      await button(page, '새 화풍 초안 · 대표 그림 1장 · 이어서').click()
      await page.getByLabel('복제할 화풍').selectOption({ label: '먹선 · 3판' })
      await button(page, '복제').click()
      await expect(page.getByRole('heading', { name: '먹선 복제' })).toBeVisible()
      await expect(page.getByLabel('설명 글')).toHaveValue('굵은 선과 납작한 면')
      await expect(reps.getByRole('img')).toHaveCount(4)
      await tab(page, '시험 그림').click()
      await expect(history.getByRole('button')).toHaveCount(0)
      await button(page, '화풍').click()
      await button(page, '먹선 복제 지우기').click()
      await button(page, '먹선 복제 지우기 확인').click()
      await expect(button(page, '먹선 복제')).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('직접 채운 초안의 이름과 이어서 넣은 그림이 다시 열어도 남는다', async () => {
  const fixture = await lnFixture('초안 이어서')
  try {
    const files = await Promise.all(['#113355', '#557799', '#334411'].map(async (color, i) => {
      const path = join(fixture.dir, `그림 ${i + 1}.png`)
      await writeFile(path, png(8, color))
      return path
    }))
    await fixture.run(async (page, app) => {
      await installFake(app)
      await tab(page, '화풍').click()
      await button(page, '새 화풍').click()
      await setPictures(app, files)
      await button(page, '파일 고르기').click()
      await requestInference(page, app, '초안 채우기')
      await finishInference(app, { ok: false, error: '초안 응답 실패' })
      await button(page, '직접 채우기').click()
      await page.getByLabel('설명 글').fill('이름보다 설명을 먼저 적는다.')
      await page.getByRole('group', { name: '외곽선', exact: true }).getByRole('button', { name: '한 색', exact: true }).click()
      await button(page, '화풍').click()
      await button(page, '새 화풍 초안 · 대표 그림 3장 · 이어서').click()
      await expect(page.getByLabel('화풍 이름')).toHaveValue('')
      await expect(page.getByLabel('설명 글')).toHaveValue('이름보다 설명을 먼저 적는다.')
      await expect(page.getByLabel('외곽선 색')).toBeEnabled()
      await expect(button(page, '저장 · 1판')).toBeDisabled()
      const extraPicture = join(fixture.dir, '더한 그림.png')
      await writeFile(extraPicture, png(8, '#991133'))
      await setPictures(app, [extraPicture])
      await page.getByLabel('화풍 이름').fill('직접 채운 화풍')
      await button(page, '파일 고르기').click()
      const reps = page.getByRole('region', { name: '대표 그림', exact: true })
      await expect(reps.getByRole('img', { name: '더한 그림.png' })).toBeVisible()
      await page.getByLabel('설명 글').fill('두 가지 색으로 나눈다.')
      await button(page, '화풍').click()
      const resume = button(page, '직접 채운 화풍 · 대표 그림 4장 · 이어서')
      await resume.click()
      await expect(page.getByLabel('화풍 이름')).toHaveValue('직접 채운 화풍')
      await expect(reps.getByRole('img', { name: '더한 그림.png' })).toBeVisible()
      await expect(page.getByLabel('설명 글')).toHaveValue('두 가지 색으로 나눈다.')
      if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'a-style.png') })
      page.once('dialog', (dialog) => void dialog.dismiss())
      await button(page, '초안 버리기').click()
      await expect(page.getByLabel('화풍 이름')).toHaveValue('직접 채운 화풍')
      expect(await listStyleDrafts(fixture.library)).toHaveLength(1)
      page.once('dialog', (dialog) => void dialog.accept())
      await button(page, '초안 버리기').click()
      await expect(page.getByRole('region', { name: '화풍 목록' })).toBeVisible()
      await expect(resume).toHaveCount(0)
      expect(await listStyleDrafts(fixture.library)).toHaveLength(0)
    })
  } finally {
    await fixture.dispose()
  }
})


test('목록 오류를 복구하고 첫 저장의 새 시험 기록이 도착할 때까지 기다린다', async () => {
  const fixture = await lnFixture('화풍 목록 복구')
  try {
    const lib = fixture.library
    await createPalette(lib, '기본 두 색')
    const { palettes } = await listPalettes(lib)
    const draft = await createStyleDraft(lib)
    const fields = { ...inferred, name: '먹선', paletteRef: null }
    const edit = { ...fields, representativeImages: [] }
    await saveStyleDraft(lib, { ...draft, fields })
    const savedTest = await saveTest(lib, { root: lib.root, target: draft, subject: '여행자', version: null, edit }, '#121212')
    await fixture.run(async (page, app) => {
      await app.evaluate(({ ipcMain }, { palettes, savedTest, paletteList, styleList, styleTests }) => {
        let failStyleList = false
        let failPaletteList = true
        ipcMain.on('w79:b:fail-style-list', () => { failStyleList = true })
        ipcMain.on('w79:b:recover-style-list', () => { failStyleList = false })
        ipcMain.on('w79:b:recover-palette-list', () => { failPaletteList = false })
        ipcMain.removeHandler(styleList)
        ipcMain.handle(styleList, () => failStyleList ? { ok: false, error: '목록 읽기 오류' }
          : { ok: true, value: { styles: [], unreadable: [] } })
        ipcMain.removeHandler(paletteList)
        ipcMain.handle(paletteList, () => failPaletteList ? { ok: false, error: '팔레트 읽기 오류' }
          : { ok: true, value: palettes, unreadable: [] })
        ipcMain.removeHandler(styleTests)
        ipcMain.handle(styleTests, (_event, _root, target: StyleTarget) => 'draftId' in target
          ? { ok: true, value: [savedTest] }
          : new Promise((resolve) => ipcMain.once('w79:b:finish-history', () => resolve({ ok: true, value: [savedTest] }))))
      }, { palettes, savedTest, paletteList: PALETTE_IPC.list, styleList: STYLE_IPC.list, styleTests: STYLE_IPC.tests })

      await tab(page, '화풍').click()
      const library = page.getByRole('region', { name: '화풍 목록' })
      await expect(library.getByText('화풍 없음', { exact: true })).toBeVisible()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:fail-style-list', null))
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(library.getByText('화풍 목록 읽기 실패')).toBeVisible()
      await expect(library.getByText('화풍 지우기 실패')).toHaveCount(0)
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:recover-style-list', null))
      await button(page, '다시 읽기').click()
      await expect(library.getByText('화풍 없음', { exact: true })).toBeVisible()
      await expect(library.getByText('화풍 목록 읽기 실패')).toHaveCount(0)

      await button(page, '먹선 · 대표 그림 0장 · 이어서').click()
      const panel = page.getByRole('region', { name: '시험 그림', exact: true })
      const record = panel.getByLabel('시험 그림 기록').getByRole('button')
      const fields = page.getByRole('region', { name: '고를 값' })
      await expect(fields.getByText('팔레트 목록 읽기 실패')).toBeVisible()
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:recover-palette-list', null))
      await button(page, '팔레트 다시 읽기').click()
      await expect(fields.getByRole('option', { name: '기본 두 색 1판 · 2색' })).toHaveCount(1)
      await expect(fields.getByText('팔레트 목록 읽기 실패')).toHaveCount(0)
      await tab(page, '시험 그림').click()
      await expect(record).toHaveCount(1)
      await button(page, '저장 · 1판').click()
      await expect(page.getByText('1판 저장됨')).toBeVisible()
      await expect(panel.getByText('시험 기록 읽는 중')).toBeVisible()
      await expect(record).toHaveCount(0)
      await expect(button(page, '기록 지우기')).toBeDisabled()
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('w79:b:finish-history'))).toBe(1)
      await app.evaluate(({ ipcMain }) => ipcMain.emit('w79:b:finish-history', null))
      await expect(record).toBeVisible()
      await expect(button(page, '기록 지우기')).toBeEnabled()
    })
  } finally {
    await fixture.dispose()
  }
})

test('화풍을 지울 수 없는 까닭과 보관판 충돌을 바로 보여 준다', async () => {
  const fixture = await lnFixture('화풍 저장 충돌')
  const lib = fixture.library
  try {
    const draft = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, draft, [{ bytes: png(8, '#113355'), name: '대표 그림' }])
    const style = await publishStyleDraft(lib, draft.draftId, {
      ...inferred, name: '기록할 화풍', paletteRef: null, representativeImages: [picture]
    }, draft.revision)
    const { representativeImages: _images, ...fields } = style
    await writeJsonAtomic(join(libraryPaths.styles(lib.root), '.drafts', style.styleId, 'draft.json'), {
      ...draft, revision: draft.revision + 1, fields: { ...fields, name: '복구한 초안' }
    })
    await symlink(join(fixture.dir, 'offline'), libraryPaths.asset(lib.root, 'offline-asset'), 'dir')
    await writeJsonAtomic(join(libraryPaths.styles(lib.root), style.styleId, 'v2.json'), { ...style, version: 2 })

    await fixture.run(async (page) => {
      await tab(page, '화풍').click()
      const library = page.getByRole('region', { name: '화풍 목록' })
      await expect(button(page, '복구한 초안 · 대표 그림 0장 · 이어서 (공개 뒤 남은 작업)')).toBeVisible()
      await expect(library.getByRole('status').filter({ hasText: '1판은 저장됐지만 초안에 추가 작업이 남아 있습니다' })).toBeVisible()
      const unavailable = /에셋 offline-asset의 화풍 사용처를 읽을 수 없습니다.*저장소 연결을 확인/
      await expect(library.getByRole('status').filter({ hasText: unavailable })).toBeVisible()
      await expect(button(page, '기록할 화풍 지우기')).toBeDisabled()
      await button(page, '기록할 화풍').click()
      const usage = page.getByRole('region', { name: '이 화풍을 쓰는 에셋' })
      await expect(usage.getByRole('status').filter({ hasText: unavailable })).toBeVisible()
      await expect(button(page, '화풍 지우기')).toBeDisabled()
      await page.getByLabel('화풍 이름').fill('다시 쓴 화풍')
      await button(page, '새 판 저장 · 2판').click()
      await expect(page.getByRole('status').filter({ hasText: /보관판과 현재 화풍 판의 기록이 맞지 않습니다.*확인한 뒤 다시 시도/ })).toBeVisible()
      await expect(page.getByLabel('화풍 이름')).toHaveValue('다시 쓴 화풍')
      expect(await readStyle(lib, style.styleId)).toEqual(style)
    })
  } finally {
    await fixture.dispose()
  }
})

test('읽을 수 없는 화풍 복구 기록을 알리고 다른 화풍을 계속 저장한다', async () => {
  const fixture = await lnFixture('화풍 복구 기록 충돌')
  const lib = fixture.library
  try {
    const draft = await createStyleDraft(lib)
    const style = await publishStyleDraft(lib, draft.draftId, {
      ...inferred, name: '보관할 화풍', paletteRef: null, representativeImages: []
    }, draft.revision)
    const pending = join(libraryPaths.styles(lib.root), '.pending-edits')
    await writeFile(join(pending, 'style.json'), '{')
    await fixture.run(async (page) => {
      await tab(page, '화풍').click()
      const library = page.getByRole('region', { name: '화풍 목록' })
      await expect(library.getByRole('status').filter({ hasText: /화풍 복구 기록 충돌.*styles\/.pending-edits/ })).toBeVisible()
      await button(page, '보관할 화풍').click()
      await page.getByLabel('화풍 이름').fill('계속 쓴 화풍')
      await button(page, '새 판 저장 · 2판').click()
      await expect.poll(async () => (await readStyle(lib, style.styleId)).name).toBe('계속 쓴 화풍')
      const files = await readdir(pending)
      expect(files).toHaveLength(1)
      expect(await readFile(join(pending, files[0]), 'utf8')).toBe('{')
    })
  } finally {
    await fixture.dispose()
  }
})
