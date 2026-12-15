import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, readStyle, saveStyle } from '../../src/core/styles'
import { RUN_IPC } from '../../src/shared/runs'
import { STYLE_RUN_IPC, type StyleEdit } from '../../src/shared/styles'
import { prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, pythonPath, shot, taskCard, taskHead } from './w74Tasks'

// W79 묶음 F · 디자인 고르기와 픽셀 손질의 화풍: 남길 특징, 다시 그리기(잠금, 그만두기, 실패 두 갈래), 비교와 받기·버리기,
// 다시 그린 안으로 확정한 PNG가 그대로 픽셀 손질로, 대표 그림과 나란히, 새 판으로 다시, 찾을 수 없는 화풍, 화풍 없는 옛 에셋.
// The AI answers (제안, 다시 그리기) are fakes in the main process; the pictures they name are put in the asset's blobs here.

const edit: StyleEdit = {
  name: '먹선', description: '검은 선과 적은 명암.',
  drawing: { outline: { mode: 'one-color', color: '#14121a' }, shadingSteps: 2, lightDirection: 'upper-left', proportions: 'mannequin', detail: 'normal' },
  pixelization: { dithering: 'off', edgeMidtones: false }, paletteRef: null, representativeImages: []
}

/** 먹선 1판 with one 대표 그림. */
async function inkStyle(lib: Library) {
  const draft = await createStyleDraft(lib)
  const images = await putStyleImages(lib, draft, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand3.png')), name: '대표 시안' }])
  return publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: images })
}

/** A character whose request and 시안 run are fixed to `style` (or none), with two 시안 from the fixtures. */
async function character(lib: Library, name: string, style: { styleId: string; version: number } | null, partRig?: 'biped') {
  const { asset } = await createCharacter(lib.root, { name, request: `작은 ${name}`, gameId: null, partRig, mannequin: false })
  let snapshotId: string | null = null
  if (style) {
    const pinned = await pinAssetStyle(asset, style)
    snapshotId = pinned.styleSnapshotId
    const path = join(asset.dir, 'character-request.json')
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...pinned }))
  }
  // Run ids are plain letters and digits, as the app makes them.
  const runId = `design-${asset.meta.assetId.replace(/[^\w-]/g, '')}`
  await mkdir(join(asset.dir, 'runs', runId), { recursive: true })
  await writeFile(join(asset.dir, 'runs', runId, 'prepared.json'), JSON.stringify({ design: { mannequinReference: false, ...(snapshotId ? { styleSnapshotId: snapshotId } : {}) } }))
  await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId, tool: 'codex' },
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId, tool: 'codex' }
  ])
  return asset
}

/**
 * 새로 그린 그림 and the fitted 64×64 two-color picture, in the asset's blobs as the redraw handler leaves them. `shift`
 * moves the body sideways, so each 다시 그리기 can answer a picture of its own (리뷰 13).
 */
async function redrawPictures(asset: AssetHandle, shift = 0) {
  const original = blankImage(256, 256)
  for (let y = 40; y < 230; y++) for (let x = 90 + shift; x < 170 + shift; x++) setPixel(original, x, y, '#3a3355')
  const fitted = blankImage(64, 64)
  for (let y = 12; y < 60; y++) for (let x = 24 + shift; x < 40 + shift; x++) setPixel(fitted, x, y, y < 24 ? '#c0602e' : '#3a3355')
  const o = await asset.blobs.put(encodePng(original), 'png')
  const f = await asset.blobs.put(encodePng(fitted), 'png')
  return {
    original: { hash: o.hash, ext: 'png' as const, name: '새로 그린 그림', width: 256, height: 256 },
    fitted: { hash: f.hash, ext: 'png' as const, name: '다시 그린 안', width: 64, height: 64 }
  }
}

type Reply = { state: string; [key: string]: unknown }

/**
 * Fakes for 제안 받기 and 다시 그리기. Each 다시 그리기 waits for `release(reply)`; `cancels` counts 그만두기 calls.
 */
async function fakeStyleRuns(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }, channels) => {
    const g = globalThis as unknown as { redrawCalls: unknown[]; cancelCalls: number; suggestCalls: number }
    g.redrawCalls = []
    g.cancelCalls = 0
    g.suggestCalls = 0
    ipcMain.removeHandler(channels.suggestFeatures)
    ipcMain.handle(channels.suggestFeatures, () => {
      g.suggestCalls++
      return { ok: true, value: [
        { id: 'eye', name: '눈', note: '얼굴 경계', box: { x: 40, y: 15, width: 15, height: 8 } },
        { id: 'key', name: '열쇠', note: '고리 · 이빨 둘', box: { x: 60, y: 50, width: 30, height: 12 } }
      ] }
    })
    ipcMain.removeHandler(channels.redraw)
    ipcMain.handle(channels.redraw, (_event, input: unknown) => new Promise((resolve) => {
      g.redrawCalls.push(input)
      ipcMain.once('test:redraw-release', (_e: unknown, reply: unknown) => resolve({ ok: true, value: reply }))
    }))
    ipcMain.removeHandler(channels.cancelRedraw)
    ipcMain.handle(channels.cancelRedraw, () => {
      g.cancelCalls++
      return { ok: true, value: undefined }
    })
  }, STYLE_RUN_IPC)
  return {
    // Waits until the 다시 그리기 asked is held here, then answers it.
    release: async (reply: Reply) => {
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('test:redraw-release'))).toBe(1)
      await app.evaluate(({ ipcMain }, r) => { ipcMain.emit('test:redraw-release', {}, r) }, reply)
    },
    calls: () => app.evaluate(() => {
      const g = globalThis as unknown as { redrawCalls: unknown[]; cancelCalls: number; suggestCalls: number }
      return { redraw: g.redrawCalls, cancel: g.cancelCalls, suggest: g.suggestCalls }
    })
  }
}

const features = (page: Page) => page.getByRole('region', { name: '남길 특징' })
const status = (page: Page) => page.locator('.redraw-status')
const pickFirst = async (page: Page) => {
  const first = page.locator('.design-card').nth(0)
  await expect(first).toContainText('계산 끝', { timeout: 60_000 })
  await first.getByRole('button', { name: '이 시안 고르기' }).click()
  await expect(first.getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
}

/** Drags a box over the picked 시안 (the first picture of the redraw row). */
async function drawBox(page: Page): Promise<void> {
  const frame = page.getByRole('region', { name: '고른 시안 다시 그리기' }).locator('.redraw-frame').first()
  await frame.scrollIntoViewIfNeeded()
  const box = await frame.boundingBox()
  if (!box) throw new Error('시안 그림이 없습니다.')
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9, { steps: 4 })
  await page.mouse.up()
}

// F01: 제안 받기 (bad boxes dropped), 빼기·되살리기, 더하기; 다시 그리기 locks 확정 and 특징 고치기; the comparison opens
// with 비교 닫기·비교 열기; 받기 makes 다시 그린 안 the 쓸 그림, and 확정 hands that very PNG to 픽셀 손질, where
// 대표 그림과 나란히 shows the fixed 판 beside the work picture without moving it. Then 새 판으로 다시.
test('F01 남길 특징, 다시 그리기 받기, 다시 그린 안 확정, 대표 그림과 나란히, 새 판으로 다시', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F01')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const asset = await character(lib, '톨', style, 'biped')
    const pictures = await redrawPictures(asset)
    await saveStyle(lib, style.styleId, 1, { ...edit, representativeImages: style.representativeImages, drawing: { ...edit.drawing, shadingSteps: 3 } })
    const app = await launchTaskApp(fixture.userData, lib.root)
    try {
      const fake = await fakeStyleRuns(app)
      const page = await openPage(app)
      await button(page, '톨').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(taskCard(page, '자세 확인')).toHaveCount(0)
      await expect(page.locator('.asset-line')).toContainText('화풍 먹선 1판')
      await expect(page.locator('.asset-line')).toContainText('새 판 2판 있음')
      const first = page.locator('.design-card').nth(0)
      await expect(first.locator('.design-card-tags')).toHaveText(/자세 · 자유\s*먹선 1판/)
      await pickFirst(page)
      await expect(status(page)).toHaveText('시안 1 고름')
      await expect(features(page)).toContainText('제안 없음')

      // 제안 받기: the AI's whole-pixel boxes are kept as shares of the 시안.
      await features(page).getByRole('button', { name: '제안 받기' }).click()
      await expect(features(page).locator('.redraw-feature-name')).toHaveText(['눈', '열쇠'])
      await features(page).getByRole('button', { name: '열쇠 빼기' }).click()
      await expect(features(page)).toContainText('1 · 빠짐 1')
      await features(page).getByRole('button', { name: '열쇠 되살리기' }).click()
      await expect(features(page).locator('h3')).toHaveText('남길 특징 2')

      // 더하기: only 끝 and 취소 while the box is drawn.
      await features(page).getByRole('button', { name: '특징 더하기' }).click()
      await expect(status(page)).toHaveText('특징 더하는 중')
      await expect(features(page).getByRole('button', { name: '눈 옮기기' })).toBeDisabled()
      await expect(button(page, '다시 그리기')).toBeDisabled()
      await features(page).getByLabel('새 특징 이름').fill('장화')
      await expect(features(page).getByRole('button', { name: '새 특징 끝' })).toBeDisabled()
      await drawBox(page)
      await features(page).getByRole('button', { name: '새 특징 끝' }).click()
      await expect(features(page).locator('.redraw-feature-name')).toHaveText(['눈', '열쇠', '장화'])
      await expect(features(page)).toContainText('더함')
      await expect(features(page).locator('.redraw-attach')).toHaveText(/^다시 그리기에 붙임 · 특징 3 · 먹선 1판 그림과 픽셀화 값 · 팔레트/)
      // 옮기기: a new box, kept on the 시안.
      await features(page).getByRole('button', { name: '눈 옮기기' }).click()
      await expect(status(page)).toHaveText('눈 옮기는 중')
      await drawBox(page)
      await features(page).getByRole('button', { name: '눈 끝' }).click()
      await expect(status(page)).toHaveText('시안 1 고름')
      const savedFeatures = async () => Object.values((JSON.parse(await readFile(join(asset.dir, 'design-redraw.json'), 'utf8')) as
        { candidates: Record<string, { features: { id: string; box: { x: number } }[] }> }).candidates)[0].features
      // 눈 moved: its box is saved where it was drawn (the 시안's left edge was 40px of 768 before).
      await expect.poll(async () => (await savedFeatures())[0].box.x).toBeGreaterThan(0.25)
      expect((await savedFeatures()).map(({ id }) => id).slice(0, 2)).toEqual(['eye', 'key'])
      await shot(page, 'f01-features')

      // 다시 그리기: 확정, 시안 고르기 and 특징 고치기 wait; 그만두기 takes its place.
      const confirm = page.getByRole('button', { name: /^시안 1로 확정 · / })
      await expect(confirm).toHaveText('시안 1로 확정 · 게임 크기 미리보기')
      await button(page, '다시 그리기').click()
      await expect(status(page)).toHaveText(/^다시 그리는 중 · \d+초$/)
      await expect(button(page, '그만두기')).toBeEnabled()
      await expect(confirm).toBeDisabled()
      await expect(features(page).getByRole('button', { name: '눈 옮기기' })).toBeDisabled()
      await expect(page.locator('.design-card').nth(1).getByRole('button', { name: '이 시안 고르기' })).toBeDisabled()
      const [sent] = (await fake.calls()).redraw as { candidateId: string; features: { name: string; box: { x: number; y: number; width: number; height: number } }[] }[]
      expect(sent.features.map(({ name }) => name)).toEqual(['눈', '열쇠', '장화'])
      // Back in whole pixels of the 시안 for the AI: 열쇠 as it was suggested.
      expect(sent.features[1].box).toEqual({ x: 60, y: 50, width: 30, height: 12 })
      expect(Object.values(sent.features[2].box).every(Number.isInteger)).toBe(true)
      await fake.release({ state: 'ready', ...pictures })

      // The comparison opens on 게임 크기 미리보기 ↔ 다시 그린 안.
      const result = page.getByRole('region', { name: '다시 그린 안', exact: true })
      await expect(result).toBeVisible()
      await expect(status(page)).toHaveText('다시 그림 · 받기 전')
      await expect(page.getByLabel('왼쪽 그림').locator('select')).toHaveValue('게임 크기 미리보기')
      await expect(page.getByLabel('오른쪽 그림').locator('select')).toHaveValue('다시 그린 안')
      await expect(result).toContainText('64×64 · 2색')
      await expect(result).toContainText(/게임 크기 미리보기와 다른 픽셀\s*[\d,]+개/)
      await expect(result).toContainText(/줄인 시안과 실루엣 겹침\s*\d+%/)
      await expect(result.locator('.redraw-check-list')).toContainText('확인 필요')
      await expect(page.getByLabel('투명도')).toBeDisabled()
      await page.getByRole('group', { name: '비교 방식' }).getByRole('button', { name: '겹쳐 보기 · 끔' }).click()
      await expect(page.getByLabel('투명도')).toBeEnabled()
      await expect(page.getByLabel('위 그림').locator('select')).toHaveValue('다시 그린 안')
      await shot(page, 'f01-compare')
      // 비교 닫기 keeps it waiting; 비교 열기 opens it again.
      await button(page, '비교 닫기').click()
      await expect(page.getByRole('region', { name: '고른 시안 다시 그리기' })).toContainText('받기 전')
      await button(page, '비교 열기').click()
      await result.getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('다시 그린 안 받음')
      await expect(page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /다시 그린 안/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(confirm).toHaveText('시안 1로 확정 · 다시 그린 안')

      // 쓸 그림 back and forth, then 확정 with 다시 그린 안: 픽셀 손질 gets that PNG.
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /게임 크기 미리보기/ }).click()
      await expect(confirm).toHaveText('시안 1로 확정 · 게임 크기 미리보기')
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /다시 그린 안/ }).click()
      await expect(confirm).toHaveText('시안 1로 확정 · 다시 그린 안')
      await expect(confirm).toBeEnabled()
      await confirm.click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판', { timeout: 60_000 })
      const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      const cel = handed.document.layers[0].kind === 'pixel' ? handed.document.layers[0].cels.f1 : null
      expect(cel?.image.hash).toBe(pictures.fitted.hash)
      expect([handed.document.width, handed.document.height]).toEqual([64, 64])

      // 픽셀 손질: 대표 그림과 나란히 shows 먹선 1판 beside the picture, which stays where it was.
      await taskCard(page, '픽셀 손질').click()
      await expect(taskHead(page)).toHaveText('픽셀 손질')
      const toggle = page.getByRole('button', { name: /^대표 그림과 나란히 · / })
      await expect(toggle).toHaveText('대표 그림과 나란히 · 끔')
      await expect(toggle).toBeEnabled()
      const picture = page.locator('.redraw-pixel-row .task-picture')
      const before = await picture.boundingBox()
      await toggle.click()
      await expect(toggle).toHaveText('대표 그림과 나란히 · 켬')
      await expect(page.locator('.redraw-style-column')).toContainText('대표 그림 · 먹선 1판')
      await expect(page.locator('.redraw-style-column img')).toHaveCount(1)
      expect(await picture.boundingBox()).toEqual(before)
      await shot(page, 'f01-side-by-side')

      await button(page, '픽셀 손질 확정').click()
      await expect(taskCard(page, '픽셀 손질')).toContainText('확정함 · 1판', { timeout: 60_000 })
      await expect(taskCard(page, '게임에 보내기')).toContainText('부위를 확정하면 열림')
      await button(page, '다음 단계로 · 관절').click()
      await expect(page.locator('.stage-title h1')).toHaveText('관절')
      await button(page, '픽셀 손질로 돌아가기').click()
      await expect(taskHead(page)).toHaveText('픽셀 손질')

      // 새 판으로 다시: the confirmation, then the request points at 2판 and the 시안 request is sent.
      await app.evaluate(({ ipcMain }, channel) => {
        const g = globalThis as unknown as { started: unknown[] }
        g.started = []
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, (_event, request: unknown) => {
          g.started.push(request)
          return { ok: true, message: '시안 요청을 보냈습니다.', run: null }
        })
      }, RUN_IPC.start)
      await button(page, '새 판으로 다시').click()
      const dialog = page.getByRole('dialog', { name: '먹선 2판으로 다시' })
      await expect(dialog).toContainText('1판 → 2판 · 명암 단계 2 → 3')
      await expect(dialog).toContainText('지금 그림은 먹선 1판 작업으로 남음')
      await dialog.getByRole('button', { name: '취소' }).click()
      await expect(dialog).toHaveCount(0)
      await button(page, '새 판으로 다시').click()
      await dialog.getByRole('button', { name: '새 판으로 다시' }).click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(page.locator('.asset-line')).toContainText('화풍 먹선 2판')
      await expect(page.locator('.asset-line')).not.toContainText('새 판')
      await expect.poll(() => app.evaluate(() => (globalThis as unknown as { started: unknown[] }).started.length), { timeout: 30_000 }).toBe(1)
      const request = JSON.parse(await readFile(join(asset.dir, 'character-request.json'), 'utf8')) as { styleRef: { version: number } }
      expect(request.styleRef.version).toBe(2)
      // The 시안 already made keep the 판 they were asked with.
      await expect(page.locator('.design-card').nth(0).locator('.design-card-tags')).toContainText('먹선 1판')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F02: 그만두기 keeps the 다시 그린 안 already taken and drops the late answer; 새로 그리지 못함 and 격자 맞추지 못함 each
// say so with 오류 상세; 버리기 keeps what was taken.
test('F02 다시 그리기 그만두기와 늦은 응답, 실패 두 갈래, 버리기', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F02')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const asset = await character(lib, '녹 병정', style)
    const pictures = await redrawPictures(asset)
    const late = await redrawPictures(asset, 4)
    const thrown = await redrawPictures(asset, 8)
    const taken = async () => Object.values((JSON.parse(await readFile(join(asset.dir, 'design-redraw.json'), 'utf8')) as
      { candidates: Record<string, { received: { runId: string; fitted: { hash: string } } | null }> }).candidates)[0].received
    const app = await launchTaskApp(fixture.userData, lib.root)
    try {
      const fake = await fakeStyleRuns(app)
      const page = await openPage(app)
      await button(page, '녹 병정').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await pickFirst(page)
      const column = page.getByRole('region', { name: '고른 시안 다시 그리기' })
      await expect(column).toContainText('다시 그린 안없음')

      // A first one taken.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'ready', ...pictures })
      await page.getByRole('region', { name: '다시 그린 안', exact: true }).getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('다시 그린 안 받음')
      const first = await taken()
      expect(first?.fitted.hash).toBe(pictures.fitted.hash)

      // 그만두기: the taken one and 쓸 그림 stay; the answer that arrives after is dropped.
      await button(page, '다시 그리기').click()
      await expect(status(page)).toHaveText(/^다시 그리는 중/)
      await button(page, '그만두기').click()
      await expect(status(page)).toHaveText('다시 그리기 그만둠 · 받은 안 그대로')
      expect((await fake.calls()).cancel).toBe(1)
      await fake.release({ state: 'ready', ...late })
      await expect(page.getByRole('region', { name: '다시 그린 안', exact: true })).toHaveCount(0)
      await expect(column).toContainText('받음')
      expect(await taken()).toEqual(first)
      await expect(page.getByRole('button', { name: /^시안 1로 확정 · / })).toHaveText('시안 1로 확정 · 다시 그린 안')

      // 새로 그리지 못함.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'draw-failed', error: 'AI 응답 없음' })
      await expect(status(page)).toHaveText('다시 그리지 못함')
      await expect(column).toContainText('새로 그리지 못함')
      await column.getByText('오류 상세').click()
      await expect(column).toContainText('AI 응답 없음')
      await shot(page, 'f02-draw-failed')

      // 격자 맞추지 못함, with the picture drawn kept.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'fit-failed', original: pictures.original, error: '찾은 격자 15.8픽셀 · 맞지 않는 줄 9개' })
      await expect(column).toContainText('격자 맞추지 못함')
      await expect(column.locator('img[alt="새로 그린 그림"]')).toBeVisible()
      await expect(page.getByRole('button', { name: /^시안 1로 확정 · / })).toHaveText('시안 1로 확정 · 다시 그린 안')

      // 버리기 keeps the one taken before.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'ready', ...thrown })
      await page.getByRole('region', { name: '다시 그린 안', exact: true }).getByRole('button', { name: '버리기' }).click()
      await expect(column).toContainText('받음')
      expect(await taken()).toEqual(first)
      // A picture the handler did not leave in the asset is not taken.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'ready', original: pictures.original, fitted: { ...pictures.fitted, hash: 'f'.repeat(64) } })
      await expect(column).toContainText('새로 그리지 못함')
      await column.getByText('오류 상세').click()
      await expect(column).toContainText('다시 그린 그림을 에셋에서 찾을 수 없습니다.')
      expect(await taken()).toEqual(first)

      // 확정 hands the one taken first to 픽셀 손질, not the late or thrown ones.
      await page.getByRole('button', { name: '시안 1로 확정 · 다시 그린 안' }).click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판', { timeout: 60_000 })
      const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      const cel = handed.document.layers[0].kind === 'pixel' ? handed.document.layers[0].cels.f1 : null
      expect(cel?.image.hash).toBe(pictures.fitted.hash)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F03: a 시안 asked with a 판 the library no longer has: 찾을 수 없음 with 다시 찾기 and 다른 화풍 고르기, 다시 그리기 and
// 대표 그림과 나란히 off. An old asset with no 화풍: 화풍 없음, 다시 그리기 on with 특징·팔레트·크기 only.
test('F03 찾을 수 없는 화풍과 화풍 없는 옛 에셋', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F03')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const other = await (async () => {
      const draft = await createStyleDraft(lib)
      return publishStyleDraft(lib, draft.draftId, { ...edit, name: '색면' })
    })()
    await character(lib, '종지기', style)
    await character(lib, '쥐', null)
    // 리뷰 12: a 화풍 사본 lost from the asset is not 화풍 없음.
    const lost = await character(lib, '등대지기', style)
    await rm(join(lost.dir, 'style-snapshots'), { recursive: true, force: true })
    // 먹선 goes away from the library (its copies stay in the asset).
    await rm(join(lib.root, 'styles', `${style.styleId}.json`))
    await rm(join(lib.root, 'styles', style.styleId), { recursive: true, force: true })
    await expect(readStyle(lib, style.styleId, 1)).rejects.toThrow()
    const app = await launchTaskApp(fixture.userData, lib.root)
    try {
      await fakeStyleRuns(app)
      const page = await openPage(app)
      await button(page, '종지기').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      const line = page.locator('.asset-line')
      await expect(line).toContainText('화풍 먹선 1판')
      await expect(line).toContainText('찾을 수 없음')
      await pickFirst(page)
      await expect(page.locator('.design-card').nth(0).locator('.design-card-tags')).toContainText('찾을 수 없음')
      await expect(button(page, '다시 그리기')).toBeDisabled()
      await expect(button(page, '대표 그림과 나란히 · 끔')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('찾을 수 없음')
      await line.getByRole('button', { name: '다시 찾기' }).click()
      await expect(line).toContainText('찾을 수 없음')
      await line.getByRole('button', { name: '다른 화풍 고르기' }).click()
      await expect(line.getByLabel('다른 화풍')).toHaveValue(`${other.styleId}|1`)
      await line.getByRole('button', { name: '고르기' }).click()
      const dialog = page.getByRole('dialog', { name: '색면 1판으로 다시' })
      await expect(dialog).toContainText('먹선 1판 → 색면 1판')
      await expect(dialog.getByRole('button', { name: '이 화풍으로 다시' })).toBeEnabled()
      await dialog.getByRole('button', { name: '취소' }).click()
      await shot(page, 'f03-missing')

      await button(page, '라이브러리').click()
      await button(page, '쥐').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(page.locator('.asset-line')).toContainText('화풍 없음')
      await pickFirst(page)
      await expect(page.locator('.design-card').nth(0).locator('.design-card-tags')).toHaveText(/자세 · 자유\s*화풍 없음/)
      await expect(button(page, '다시 그리기')).toBeEnabled()
      await expect(features(page).locator('.redraw-attach')).toHaveText(/^다시 그리기에 붙임 · 특징 0 · 팔레트( · \d+×\d+)? · 화풍 없음$/)
      await expect(button(page, '대표 그림과 나란히 · 끔')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 없음')

      await button(page, '라이브러리').click()
      await button(page, '등대지기').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(page.locator('.asset-line')).toContainText('찾을 수 없음')
      await expect(page.locator('.asset-line').getByRole('button', { name: '다른 화풍 고르기' })).toBeVisible()
      await pickFirst(page)
      await expect(page.locator('.design-card').nth(0).locator('.design-card-tags')).toContainText('화풍 사본 읽을 수 없음')
      await expect(button(page, '다시 그리기')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 사본 읽을 수 없음')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F04 (W79F 리뷰 1·3·4·7·10·11): a 다시 그린 안 taken after the 시안 was confirmed makes a new 디자인 판 handing that PNG
// over, and 확정 판과 견주기 shows it; a 다시 그리기 that ends (ready or failed) while its screen was left reaches the screen
// opened again; 시안 요청 waits while redrawing; the comparison has 나란히, and 실제 크기 keeps both pictures together.
test('F04 확정한 시안을 다시 그린 안으로 새 판, 떠났다 와도 끝난 다시 그리기, 시안 요청 잠금, 나란히와 실제 크기', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F04')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const asset = await character(lib, '초롱', style)
    const a = await redrawPictures(asset)
    const b = await redrawPictures(asset, 4)
    const app = await launchTaskApp(fixture.userData, lib.root)
    try {
      const fake = await fakeStyleRuns(app)
      const page = await openPage(app)
      const reopen = async () => {
        await button(page, '라이브러리').click()
        await button(page, '초롱').click()
        // A confirmed design opens on 픽셀 손질.
        await expect(taskHead(page)).toHaveText('픽셀 손질')
        await taskCard(page, '디자인 고르기').click()
        await expect(taskHead(page)).toHaveText('디자인 고르기')
      }
      await button(page, '초롱').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await pickFirst(page)
      await button(page, '시안 1로 확정 · 게임 크기 미리보기').click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판', { timeout: 60_000 })
      await expect(button(page, '시안 1 확정함')).toBeDisabled()

      // 리뷰 3·7: the 시안 request waits; the screen left and opened again gets the answer.
      await button(page, '다시 그리기').click()
      await expect(status(page)).toHaveText(/^다시 그리는 중/)
      await expect(page.locator('.why-slot', { hasText: '다시 그리는 중' })).toBeVisible()
      await reopen()
      await expect(status(page)).toHaveText(/^다시 그리는 중/)
      await fake.release({ state: 'ready', ...a })
      await expect(status(page)).toHaveText('다시 그림 · 받기 전')
      await page.getByRole('region', { name: '다시 그린 안', exact: true }).getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('다시 그린 안 받음')

      // 리뷰 1: the same 시안 with the 다시 그린 안 is confirmed as 2판 and 픽셀 손질 gets that PNG.
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /게임 크기 미리보기/ }).click()
      await expect(button(page, '시안 1 확정함')).toBeDisabled()
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /다시 그린 안/ }).click()
      await button(page, '시안 1로 확정 · 다시 그린 안').click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 2판', { timeout: 60_000 })
      await expect(button(page, '시안 1 확정함')).toBeDisabled()
      const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      const cel = handed.document.layers[0].kind === 'pixel' ? handed.document.layers[0].cels.f1 : null
      expect(cel?.image.hash).toBe(a.fitted.hash)

      // 리뷰 4: 확정 판과 견주기 shows the 다시 그린 안 2판 handed over.
      await page.locator('.design-card').nth(1).getByRole('button', { name: '이 시안 고르기' }).click()
      const compare = page.getByRole('region', { name: '확정 판과 견주기' })
      await expect(compare).toContainText('확정 2판 · 시안 1 · 다시 그린 안')
      await page.locator('.design-card').nth(0).getByRole('button', { name: '이 시안 고르기' }).click()

      // 리뷰 3: a failure while the screen was left.
      await button(page, '다시 그리기').click()
      await reopen()
      await fake.release({ state: 'draw-failed', error: 'AI 응답 없음' })
      await expect(status(page)).toHaveText('다시 그리지 못함')

      // 리뷰 10·11: 나란히, and 실제 크기 with both pictures on the same 64×64 box.
      await button(page, '다시 그리기').click()
      await fake.release({ state: 'ready', ...b })
      await expect(page.getByRole('region', { name: '다시 그린 안', exact: true })).toBeVisible()
      const box = page.locator('.redraw-compare .redraw-compare-box')
      await page.getByLabel('크기', { exact: true }).selectOption('1')
      const layers = await box.locator('img').evaluateAll((imgs) => imgs.map((img) => {
        const r = img.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      }))
      expect(layers).toHaveLength(2)
      expect(layers[0]).toEqual(layers[1])
      expect(layers[0].slice(2)).toEqual([64, 64])
      await page.getByRole('group', { name: '비교 방식' }).getByRole('button', { name: '나란히 · 끔' }).click()
      await expect(box).toHaveCount(2)
      const redrawCompare = page.getByRole('region', { name: '다시 그린 안 비교' })
      await expect(redrawCompare.getByLabel('밀기')).toBeDisabled()
      await expect(redrawCompare.getByLabel('투명도')).toBeDisabled()
      await page.getByLabel('크기', { exact: true }).selectOption('8')
      await shot(page, 'f04-side')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
