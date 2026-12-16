import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, readStyle, saveStyle } from '../../src/core/styles'
import { RUN_IPC } from '../../src/shared/runs'
import type { DesignRedrawView } from '../../src/shared/stages'
import { STYLE_RUN_IPC, type StyleEdit } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchClassicTaskApp, openPage, pythonPath, shot, taskCard, taskHead, workDir } from './w74Tasks'

// W79 묶음 F · pxui · 디자인 고르기의 한 시안 흐름(시안 고르기 → 남길 특징 → 이미지 개선 → 픽셀화 → 받기)과 픽셀 손질의 화풍:
// 남길 특징, 이미지 개선(잠금, 그만두기, 실패, 받기·버리기, 건너뛰기), 단계마다 앞 그림과 비교, 픽셀화(목표 크기, 진행, 그만두기,
// 실패 까닭, 받기), 픽셀화 결과로 확정한 PNG가 그대로 픽셀 손질로, 대표 그림과 나란히, 새 판으로 다시, 찾을 수 없는 화풍, 화풍 없는 옛 에셋.
// 제안과 이미지 개선은 main process의 fake; 픽셀화는 실제 처리기와 가짜 Codex(plan.style.pixelize)로 돈다.

const edit: StyleEdit = {
  name: '먹선', description: '검은 선과 적은 명암.',
  pixelization: { outline: { mode: 'one-color', color: '#14121a' }, dithering: 'off', edgeMidtones: false }, paletteRef: null, representativeImages: []
}

/** 먹선 1판 with one 대표 그림. */
async function inkStyle(lib: Library) {
  const draft = await createStyleDraft(lib)
  const images = await putStyleImages(lib, draft, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand3.png')), name: '대표 시안' }])
  return publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: images })
}

/** A character whose request and 시안 run are fixed to `style` (or none), with two 시안 from the fixtures. */
async function character(lib: Library, name: string, style: { styleId: string; version: number } | null, partRig?: 'biped', gameId: string | null = null) {
  const { asset } = await createCharacter(lib.root, { name, request: `작은 ${name}`, gameId, partRig, mannequin: false })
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

/** A 개선한 시안 in the asset's blobs as the 이미지 개선 handler leaves it. `shift` moves the body, so each answer differs. */
async function improvedPicture(asset: AssetHandle, shift = 0) {
  const original = blankImage(256, 256)
  for (let y = 40; y < 230; y++) for (let x = 90 + shift; x < 170 + shift; x++) setPixel(original, x, y, y < 90 ? '#c0602e' : '#3a3355')
  const o = await asset.blobs.put(encodePng(original), 'png')
  return { hash: o.hash, ext: 'png' as const, name: '개선한 시안', width: 256, height: 256 }
}

type Reply = { state: string; [key: string]: unknown }

/**
 * Fakes for 제안 받기 and 이미지 개선. Each 이미지 개선 waits for `release(reply)`; `cancels` counts 그만두기 calls.
 */
async function fakeStyleRuns(app: ElectronApplication) {
  // The app registers its own style handlers once ready; replacing them before that would stop its registration midway
  // (픽셀화 then has no handler).
  await expect.poll(() => app.evaluate(({ ipcMain }, channel) =>
    (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })._invokeHandlers?.has(channel) ?? true, STYLE_RUN_IPC.cancelPixelize)).toBe(true)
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
    // Waits until the 이미지 개선 asked is held here, then answers it.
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
const improveCard = (page: Page) => page.getByRole('region', { name: '이미지 개선', exact: true })
const pixelCard = (page: Page) => page.getByRole('region', { name: '픽셀화', exact: true })
const flow = (page: Page) => page.getByRole('navigation', { name: '고른 시안 흐름' })
const status = (page: Page) => page.locator('.redraw-status')
const pickFirst = async (page: Page) => {
  const first = page.locator('.design-card').nth(0)
  await expect(first).toContainText('계산 끝', { timeout: 60_000 })
  await first.getByRole('button', { name: '이 시안 고르기' }).click()
  await expect(first.getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
}

/** Drags a box over the picked 시안 (the first picture of the 남길 특징 view). */
async function drawBox(page: Page): Promise<void> {
  const frame = page.getByRole('region', { name: '고른 시안 작업' }).locator('.redraw-frame').first()
  await frame.scrollIntoViewIfNeeded()
  const box = await frame.boundingBox()
  if (!box) throw new Error('시안 그림이 없습니다.')
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9, { steps: 4 })
  await page.mouse.up()
}

/** The asset's 이미지 개선 · 픽셀화 state as the screen reads it. */
async function redrawView(page: Page, root: string, assetId: string): Promise<DesignRedrawView> {
  const r = await page.evaluate((target) => window.aixelDesignRedraw.read(target), { root, assetId, stageId: '01-design' })
  if (!r.ok) throw new Error(r.error)
  return r.view
}

/** The picture 픽셀 손질 got from 확정. */
async function handedHash(asset: AssetHandle): Promise<string | undefined> {
  const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
  return handed.document.layers[0].kind === 'pixel' ? handed.document.layers[0].cels.f1?.image.hash : undefined
}

// F01: 제안 받기, 빼기·되살리기, 더하기; the flow line names the one 시안 and its steps; 이미지 개선 locks 확정 and 특징 고치기,
// its comparison is 시안 ↔ 개선한 시안; 받기; 픽셀화 at the asset's 목표 shows 초안 → Codex 손질, its comparison is 개선한 시안 ↔
// 픽셀화 결과 with 앱 초안 보기 folded; 받기 makes 픽셀화 결과 the 쓸 그림, and 확정 hands that very PNG to 픽셀 손질, where
// 대표 그림과 나란히 shows the fixed 판 beside the work picture without moving it. Then 새 판으로 다시.
test('F01 남길 특징, 이미지 개선 받기, 픽셀화 받기와 확정, 대표 그림과 나란히, 새 판으로 다시', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F01')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const asset = await character(lib, '톨', style, 'biped')
    const improved = await improvedPicture(asset)
    await saveStyle(lib, style.styleId, 1, { ...edit, representativeImages: style.representativeImages, pixelization: { ...edit.pixelization, edgeMidtones: true } })
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: { waitMs: 8000 } } })
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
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
      await expect(flow(page)).toHaveCount(0)
      await pickFirst(page)
      await expect(status(page)).toHaveText('시안 1 고름')
      // One 시안 goes through the line.
      await expect(flow(page)).toContainText('시안 1 한 장')
      await expect(flow(page).locator('.px-flow-step')).toHaveText([/시안 고르기\s*시안 1/, /남길 특징\s*제안 없음/, /이미지 개선\s*없음/, /픽셀화\s*없음/, /받기\s*대기/])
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
      await expect(button(page, '이미지 개선')).toBeDisabled()
      await expect(pixelCard(page).getByRole('button', { name: '픽셀화', exact: true })).toBeDisabled()
      await features(page).getByLabel('새 특징 이름').fill('장화')
      await expect(features(page).getByRole('button', { name: '새 특징 끝' })).toBeDisabled()
      await drawBox(page)
      await features(page).getByRole('button', { name: '새 특징 끝' }).click()
      await expect(features(page).locator('.redraw-feature-name')).toHaveText(['눈', '열쇠', '장화'])
      await expect(features(page)).toContainText('더함')
      await expect(features(page).locator('.redraw-attach')).toHaveText('이미지 개선·픽셀화 참고 · 특징 3 · 먹선 1판')
      await expect(flow(page).getByRole('button', { name: /^남길 특징/ })).toContainText('3개')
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

      // 이미지 개선: 확정, 시안 고르기, 특징 고치기 and 픽셀화 wait; 그만두기 takes its place.
      const confirm = page.getByRole('button', { name: /^시안 1로 확정 · / })
      await expect(confirm).toHaveText('시안 1로 확정 · 게임 크기 미리보기')
      await improveCard(page).getByRole('button', { name: '이미지 개선' }).click()
      await expect(status(page)).toHaveText(/^이미지 개선 중 · \d+초$/)
      await expect(improveCard(page).getByRole('button', { name: '그만두기' })).toBeEnabled()
      await expect(confirm).toBeDisabled()
      await expect(pixelCard(page).getByRole('button', { name: '픽셀화', exact: true })).toBeDisabled()
      await expect(features(page).getByRole('button', { name: '눈 옮기기' })).toBeDisabled()
      await expect(page.locator('.design-card').nth(1).getByRole('button', { name: '이 시안 고르기' })).toBeDisabled()
      await expect(page.getByRole('region', { name: '이미지 개선 비교' })).toContainText('개선한 시안 · 개선 중')
      const [sent] = (await fake.calls()).redraw as { candidateId: string; features: { name: string; box: { x: number; y: number; width: number; height: number } }[] }[]
      expect(sent.features.map(({ name }) => name)).toEqual(['눈', '열쇠', '장화'])
      // Back in whole pixels of the 시안 for the AI: 열쇠 as it was suggested.
      expect(sent.features[1].box).toEqual({ x: 60, y: 50, width: 30, height: 12 })
      expect(Object.values(sent.features[2].box).every(Number.isInteger)).toBe(true)
      await fake.release({ state: 'improved', original: improved })

      // Its comparison: 시안 ↔ 개선한 시안 · 받기 전.
      const improveCompare = page.getByRole('region', { name: '이미지 개선 비교' })
      await expect(status(page)).toHaveText('이미지 개선 · 받기 전')
      await expect(improveCompare.locator('.redraw-compare-labels')).toHaveText(/왼쪽 · 시안 1\s*오른쪽 · 개선한 시안 · 받기 전/)
      await expect(improveCompare.getByLabel('투명도')).toBeDisabled()
      await improveCompare.getByRole('group', { name: '비교 방식' }).getByRole('button', { name: '겹쳐 보기 · 끔' }).click()
      await expect(improveCompare.getByLabel('투명도')).toBeEnabled()
      await expect(improveCompare.locator('.redraw-compare-labels')).toHaveText(/아래 · 시안 1\s*위 · 개선한 시안 · 받기 전/)
      await expect(pixelCard(page).getByRole('button', { name: '픽셀화', exact: true })).toBeDisabled()
      await shot(page, 'f01-improve-compare')
      await improveCard(page).getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('개선한 시안 받음')
      await expect(flow(page).getByRole('button', { name: /^이미지 개선/ })).toContainText('받음')

      // 픽셀화 from the 개선한 시안 at the asset's 목표: 초안 → Codex 손질, then its comparison.
      await expect(pixelCard(page).getByRole('group', { name: '픽셀화 원본' }).getByRole('button', { name: /개선한 시안/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(pixelCard(page).locator('.px-target')).toHaveText(/목표\s*\d+×\d+px · 키 \d+px/)
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText(/^픽셀화 · (초안 만드는 중|Codex 손질 중) · \d+초$/)
      await expect(pixelCard(page).getByRole('button', { name: '그만두기' })).toBeEnabled()
      await expect(confirm).toBeDisabled()
      await expect(status(page)).toHaveText(/^픽셀화 · Codex 손질 중 · \d+초$/, { timeout: 60_000 })
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 60_000 })
      const pxCompare = page.getByRole('region', { name: '픽셀화 비교' })
      await expect(pxCompare.locator('.redraw-compare-labels')).toHaveText(/왼쪽 · 픽셀화 원본\s*오른쪽 · 픽셀화 결과 · \d+×\d+px · 받기 전/)
      // Both on the result's size, 최근접.
      const layers = await pxCompare.locator('.redraw-compare-box img').evaluateAll((imgs) => imgs.map((img) => {
        const r = img.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      }))
      expect(layers).toHaveLength(2)
      expect(layers[0]).toEqual(layers[1])
      await expect(page.locator('.px-draft img')).toBeHidden()
      await page.locator('.px-draft summary').click()
      await expect(page.locator('.px-draft img[alt="앱 초안"]')).toBeVisible()
      await shot(page, 'f01-pixelize-compare')
      // 받기 is the main button: it takes the 픽셀화 결과, confirms the 시안 with it, and opens 픽셀 손질 with that PNG.
      await expect(pixelCard(page).getByRole('button', { name: '받기 · 픽셀 손질로' })).toHaveClass(/btn-primary/)
      await expect(pixelCard(page).getByRole('button', { name: '다시 픽셀화' })).not.toHaveClass(/btn-primary/)
      await pixelCard(page).getByRole('button', { name: '받기 · 픽셀 손질로' }).click()
      await expect(taskHead(page)).toHaveText('픽셀 손질', { timeout: 60_000 })
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판')
      const taken = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.received
      expect(taken).not.toBeNull()
      expect(await handedHash(asset)).toBe(taken!.resultHash)
      await taskCard(page, '디자인 고르기').click()
      await expect(status(page)).toHaveText('픽셀화 결과 받음')
      await expect(flow(page).locator('.px-flow-step').last()).toHaveText(/받기\s*확정함/)
      await expect(page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /픽셀화 결과/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(button(page, '시안 1 확정함')).toBeDisabled()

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
      await expect(dialog).toContainText('1판 → 2판 · 경계 중간색 안 씀 → 씀')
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

// F02: 이미지 개선 그만두기 keeps the 개선한 시안 already taken and drops the late answer; 개선하지 못함 says so with 오류 상세;
// 버리기 keeps what was taken; a picture not in the asset is not taken. 건너뛰기 makes the 시안 the 픽셀화 원본; 픽셀화 그만두기,
// and 픽셀화하지 못함 with its 까닭; 다시 픽셀화.
test('F02 이미지 개선 그만두기·늦은 응답·실패·버리기, 건너뛰기, 픽셀화 그만두기와 실패 까닭', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F02')
  try {
    const lib = fixture.library
    const style = await inkStyle(lib)
    const asset = await character(lib, '녹 병정', style)
    const firstPicture = await improvedPicture(asset)
    const late = await improvedPicture(asset, 4)
    const thrown = await improvedPicture(asset, 8)
    const ai = await prepareFakeAi(workDir(fixture))
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const fake = await fakeStyleRuns(app)
      const page = await openPage(app)
      const taken = async () => Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].improved
      await button(page, '녹 병정').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await pickFirst(page)
      const card = improveCard(page)
      await expect(card.locator('h3')).toHaveText('이미지 개선 없음')

      // A first one taken.
      await card.getByRole('button', { name: '이미지 개선' }).click()
      await fake.release({ state: 'improved', original: firstPicture })
      await card.getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('개선한 시안 받음')
      const first = await taken()
      expect(first).not.toBeNull()

      // 그만두기: the taken one stays; the answer that arrives after is dropped.
      await card.getByRole('button', { name: '다시 개선' }).click()
      await expect(status(page)).toHaveText(/^이미지 개선 중/)
      await card.getByRole('button', { name: '그만두기' }).click()
      await expect(status(page)).toHaveText('이미지 개선 그만둠 · 받은 시안 그대로')
      expect((await fake.calls()).cancel).toBe(1)
      await fake.release({ state: 'improved', original: late })
      await expect(card.getByRole('button', { name: '받기' })).toHaveCount(0)
      expect(await taken()).toEqual(first)

      // 개선하지 못함.
      await card.getByRole('button', { name: '다시 개선' }).click()
      await fake.release({ state: 'draw-failed', error: 'AI 응답 없음' })
      await expect(status(page)).toHaveText('이미지 개선하지 못함')
      await expect(card.locator('h3')).toHaveText('이미지 개선 개선하지 못함')
      await card.getByText('오류 상세').click()
      await expect(card).toContainText('AI 응답 없음')
      await shot(page, 'f02-improve-failed')

      // 버리기 keeps the one taken before.
      await card.getByRole('button', { name: '다시 개선' }).click()
      await fake.release({ state: 'improved', original: thrown })
      await card.getByRole('button', { name: '버리기' }).click()
      await expect(card.locator('h3')).toHaveText('이미지 개선 받음')
      expect(await taken()).toEqual(first)
      // A picture the handler did not leave in the asset is not taken.
      await card.getByRole('button', { name: '다시 개선' }).click()
      await fake.release({ state: 'improved', original: { ...firstPicture, hash: 'f'.repeat(64) } })
      await expect(card.locator('h3')).toHaveText('이미지 개선 개선하지 못함')
      expect(await taken()).toEqual(first)

      // 건너뛰기: the 시안 is the 픽셀화 원본.
      await card.getByRole('button', { name: '건너뛰기' }).click()
      await expect(status(page)).toHaveText('이미지 개선 건너뜀')
      await expect(flow(page).getByRole('button', { name: /^이미지 개선/ })).toContainText('건너뜀')
      const sourceGroup = pixelCard(page).getByRole('group', { name: '픽셀화 원본' })
      await expect(sourceGroup.getByRole('button', { name: /^(✓ )?시안$/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('region', { name: '픽셀화 비교' }).locator('.redraw-compare-labels')).toHaveText(/왼쪽 · 시안 1\s*오른쪽 · 픽셀화 결과 없음/)

      // 픽셀화 그만두기.
      await ai.setPlan({ style: { pixelize: { waitMs: 60_000 } } })
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText(/^픽셀화 · Codex 손질 중 · \d+초$/, { timeout: 60_000 })
      await expect(page.getByRole('button', { name: /^시안 1로 확정 · / })).toBeDisabled()
      await pixelCard(page).getByRole('button', { name: '그만두기' }).click()
      await expect(status(page)).toHaveText('픽셀화 그만둠', { timeout: 30_000 })
      await expect(pixelCard(page).locator('h3')).toHaveText('픽셀화 그만둠')

      // 픽셀화하지 못함 with its 까닭; 다시 픽셀화 is there.
      await ai.setPlan({ style: { pixelize: { error: '칸 손질 도구 응답 없음' } } })
      await pixelCard(page).getByRole('button', { name: '다시 픽셀화' }).click()
      await expect(status(page)).toHaveText('픽셀화하지 못함', { timeout: 60_000 })
      await expect(pixelCard(page).locator('.px-card-error')).toContainText('칸 손질 도구 응답 없음')
      await expect(pixelCard(page).getByRole('button', { name: '다시 픽셀화' })).toBeEnabled()
      await shot(page, 'f02-pixelize-failed')
      // Nothing taken: 쓸 그림 stays 게임 크기 미리보기.
      await expect(page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /픽셀화 결과/ })).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F03: a 시안 asked with a 판 the library no longer has: 찾을 수 없음 with 다시 찾기 and 다른 화풍 고르기, 이미지 개선, 픽셀화
// and 대표 그림과 나란히 off. An old asset with no 화풍: 화풍 없음, 이미지 개선 on with 특징 only.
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
    const app = await launchClassicTaskApp(fixture.userData, lib.root)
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
      await expect(button(page, '이미지 개선')).toBeDisabled()
      await expect(pixelCard(page).getByRole('button', { name: '픽셀화', exact: true })).toBeDisabled()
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
      await expect(button(page, '이미지 개선')).toBeEnabled()
      await expect(features(page).locator('.redraw-attach')).toHaveText('이미지 개선·픽셀화 참고 · 특징 0 · 화풍 없음')
      await expect(improveCard(page)).toContainText('붙임 · 특징 0 · 화풍 없음')
      await expect(button(page, '대표 그림과 나란히 · 끔')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 없음')

      await button(page, '라이브러리').click()
      await button(page, '등대지기').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(page.locator('.asset-line')).toContainText('찾을 수 없음')
      await expect(page.locator('.asset-line').getByRole('button', { name: '다른 화풍 고르기' })).toBeVisible()
      await pickFirst(page)
      await expect(page.locator('.design-card').nth(0).locator('.design-card-tags')).toContainText('화풍 사본 읽을 수 없음')
      await expect(button(page, '이미지 개선')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 사본 읽을 수 없음')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F04 (W79F 리뷰 1·3·4·7·10·11, pxui): a 픽셀화 결과 taken after the 시안 was confirmed makes a new 디자인 판 handing that
// PNG over, and 확정 판과 견주기 shows it; an 이미지 개선 that ends (ready or failed) while its screen was left reaches the
// screen opened again; 시안 요청 waits while improving; 픽셀화 at a 목표 changed with 바꾸기; the comparison has 나란히, and
// 실제 크기 keeps both pictures together.
test('F04 확정한 시안을 픽셀화 결과로 새 판, 떠났다 와도 끝난 이미지 개선, 시안 요청 잠금, 목표 바꾸기, 나란히와 실제 크기', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the 게임 크기 미리보기 is the app\'s pixel script')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('F04')
  try {
    const lib = fixture.library
    const profileFile = join(libraryPaths.profiles(lib.root), 'quarter.json')
    const profile = {
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
      tileSize: { width: 24, height: 32 }, palette: null, style: null, characters: [], items: []
    }
    await writeFile(profileFile, JSON.stringify(profile))
    const style = await inkStyle(lib)
    const asset = await character(lib, '초롱', style, undefined, 'quarter')
    await writeFile(profileFile, JSON.stringify({ ...profile, version: 2, tileSize: { width: 32, height: 32 } }))
    await character(lib, '횃불', style)
    const a = await improvedPicture(asset)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ expectedModel: 'opus', style: { pixelize: { waitMs: 1500 } } })
    const app = await launchClassicTaskApp(fixture.userData, lib.root, ai.env)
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
      await button(page, '이미지 개선').click()
      await expect(status(page)).toHaveText(/^이미지 개선 중/)
      await expect(page.locator('.why-slot', { hasText: '이미지 개선 중' })).toBeVisible()
      await reopen()
      await expect(status(page)).toHaveText(/^이미지 개선 중/)
      await fake.release({ state: 'improved', original: a })
      await expect(status(page)).toHaveText('이미지 개선 · 받기 전')
      await improveCard(page).getByRole('button', { name: '받기' }).click()
      await expect(status(page)).toHaveText('개선한 시안 받음')

      // 목표 바꾸기: 48×48px · 키 40px, then 픽셀화 answers at that size.
      await button(page, '설정').click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await settings.getByLabel('기본 AI').selectOption('agy')
      await settings.getByLabel('픽셀화 모델').fill('gemini-4-neon-medium')
      await button(page, '저장').click()
      await expect(settings).toContainText('저장됨')
      await button(page, '닫기').click()

      const target = pixelCard(page).locator('.px-target')
      const openSize = target.getByRole('button')
      const size = page.getByRole('dialog', { name: '크기' })
      const tool = size.getByLabel('픽셀화 AI')
      const apply = size.getByRole('button', { name: '크기 적용' })
      await openSize.click()
      await expect(tool).toHaveValue('codex')
      await expect(tool.locator('option')).toHaveText(['Claude', 'Codex', 'agy'])
      await expect(size).toContainText('1칸 24×32px')
      await tool.selectOption('claude')
      await apply.click()
      await rm(profileFile)
      await reopen()
      await openSize.click()
      await expect(tool).toHaveValue('claude')
      await expect(size).toContainText('1칸 24×32px')
      await expect(size.locator('[data-size-grid="game"]')).toBeVisible()
      await size.getByLabel('캔버스 가로 (칸)').fill('1.5')
      await expect(size.getByLabel('캔버스 가로 (px)')).toHaveValue('36')
      await size.getByLabel('캔버스 가로 (칸)').fill('2')
      await expect(size.getByLabel('캔버스 가로 (px)')).toHaveValue('48')
      await size.getByLabel('캔버스 세로 (px)').fill('48')
      await expect(size.getByLabel('캔버스 세로 (칸)')).toHaveValue('1.5')
      await size.getByLabel('캐릭터 키 (px)').fill('47')
      await expect(apply).toBeDisabled()
      await expect(size).toContainText('키는 캔버스 세로보다 2px 이상 작아야 합니다.')
      await size.getByLabel('캐릭터 키 (px)').fill('40')
      await apply.click()
      await expect(target).toHaveText(/목표\s*48×48px · 키 40px/)
      await pixelCard(page).getByRole('button', { name: '픽셀화', exact: true }).click()
      await expect(status(page)).toHaveText(/^픽셀화 · Claude 손질 중/)
      await expect(openSize).toBeDisabled()
      await expect(status(page)).toHaveText('픽셀화 · 받기 전', { timeout: 60_000 })
      expect((await ai.styleCalls()).at(-1)).toMatchObject({ kind: 'pixelize', tool: 'claude', model: 'opus' })
      await expect(openSize).toBeEnabled()
      const pxCompare = page.getByRole('region', { name: '픽셀화 비교' })
      await expect(pxCompare.locator('.redraw-compare-labels')).toContainText('픽셀화 결과 · 48×48px · 받기 전')
      const pending = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.last
      expect(pending?.targetSize).toEqual({ width: 48, height: 48, characterHeight: 40 })

      const take = pixelCard(page).getByRole('button', { name: '받기 · 픽셀 손질로' })
      const sources = pixelCard(page).getByRole('group', { name: '픽셀화 원본' })
      await sources.getByRole('button', { name: '시안', exact: true }).click()
      await expect(take).toBeDisabled()
      await expect(take).toHaveAttribute('title', /원본/)
      await sources.getByRole('button', { name: '개선한 시안', exact: true }).click()
      await expect(take).toBeEnabled()
      const setHeight = async (height: string) => {
        await openSize.click()
        await size.getByLabel('캐릭터 키 (px)').fill(height)
        await apply.click()
      }
      await setHeight('39')
      await expect(take).toBeDisabled()
      await expect(take).toHaveAttribute('title', /목표/)
      await setHeight('40')
      await expect(take).toBeEnabled()

      await page.setViewportSize({ width: 1024, height: 960 })
      const toolbar = pxCompare.locator('.redraw-compare-bar')
      expect((await toolbar.boundingBox())!.height).toBeGreaterThan(36)
      const featuresToggle = page.getByRole('button', { name: /^특징 표시/ })
      const toggleOffset = () => featuresToggle.evaluate((toggle) =>
        toggle.getBoundingClientRect().top - toggle.closest('.redraw-work')!.getBoundingClientRect().top)
      const pixelOffset = await toggleOffset()
      await flow(page).getByRole('button', { name: /^남길 특징/ }).click()
      expect(await toggleOffset()).toBe(pixelOffset)
      await flow(page).getByRole('button', { name: /^이미지 개선/ }).click()
      expect(await toggleOffset()).toBe(pixelOffset)
      await flow(page).getByRole('button', { name: /^픽셀화/ }).click()
      expect(await toggleOffset()).toBe(pixelOffset)
      // 리뷰 10·11: 나란히, and 실제 크기 with both pictures on the same 48×48 box.
      const box = pxCompare.locator('.redraw-compare-box')
      await pxCompare.getByLabel('크기', { exact: true }).selectOption('1')
      const layers = await box.locator('img').evaluateAll((imgs) => imgs.map((img) => {
        const r = img.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      }))
      expect(layers).toHaveLength(2)
      expect(layers[0]).toEqual(layers[1])
      expect(layers[0].slice(2)).toEqual([48, 48])
      await pxCompare.getByRole('group', { name: '비교 방식' }).getByRole('button', { name: '나란히 · 끔' }).click()
      await expect(box).toHaveCount(2)
      await expect(pxCompare.getByLabel('밀기')).toBeDisabled()
      await expect(pxCompare.getByLabel('투명도')).toBeDisabled()
      await pxCompare.getByLabel('크기', { exact: true }).selectOption('8')
      await shot(page, 'f04-side')
      // 리뷰 1: 받기 confirms the same 시안 with the 픽셀화 결과 as 2판, and 픽셀 손질 gets that PNG.
      const stored = JSON.parse(await readFile(join(asset.dir, 'design-redraw.json'), 'utf8')) as {
        candidates: Record<string, { pixelization: { last: { palette: string[]; result: { hash: string; ext: 'png' } } } }>
      }
      const { palette, result } = Object.values(stored.candidates)[0].pixelization.last
      const hash = documentHash(pixelDocument(48, 48, palette, { hash: result.hash, ext: result.ext }))
      const checksFile = join(new StageStore<PixelDocument>(asset, '02-pixel').dir, 'checks', `${hash}.json`)
      await mkdir(checksFile)
      try {
        await take.click()
        await expect(taskHead(page)).toHaveText('디자인 고르기')
        await expect(page.getByText('디자인 판을 저장했습니다. 픽셀 작업본 인계를 다시 시도해 주세요.')).toBeVisible()
        await expect(take).toBeEnabled()
        const afterFailure = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0]
        expect(afterFailure.pixelization.last?.state).toBe('ready')
      } finally {
        await rm(checksFile, { recursive: true, force: true })
      }
      await take.click()
      await expect(taskHead(page)).toHaveText('픽셀 손질', { timeout: 60_000 })
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 2판')
      const taken = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.received
      expect(await handedHash(asset)).toBe(taken!.resultHash)
      await taskCard(page, '디자인 고르기').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(button(page, '시안 1 확정함')).toBeDisabled()
      // 쓸 그림 back to 게임 크기 미리보기 offers 확정 again; back to 픽셀화 결과 is the 판 already confirmed.
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /게임 크기 미리보기/ }).click()
      await expect(button(page, '시안 1로 확정 · 게임 크기 미리보기')).toBeEnabled()
      await page.getByRole('group', { name: '쓸 그림' }).getByRole('button', { name: /픽셀화 결과/ }).click()
      await expect(button(page, '시안 1 확정함')).toBeDisabled()

      // 리뷰 4: 확정 판과 견주기 shows the 픽셀화 결과 2판 handed over.
      await page.locator('.design-card').nth(1).getByRole('button', { name: '이 시안 고르기' }).click()
      await expect(target).not.toContainText('48×48px · 키 40px')
      const compare = page.getByRole('region', { name: '확정 판과 견주기' })
      await expect(compare).toContainText('확정 2판 · 시안 1 · 픽셀화 결과')
      await page.locator('.design-card').nth(0).getByRole('button', { name: '이 시안 고르기' }).click()

      // 리뷰 3: a failure while the screen was left.
      await button(page, '다시 개선').click()
      await reopen()
      await fake.release({ state: 'draw-failed', error: 'AI 응답 없음' })
      await expect(status(page)).toHaveText('이미지 개선하지 못함')

      await button(page, '라이브러리').click()
      await button(page, '횃불').click()
      await pickFirst(page)
      await openSize.click()
      await expect(tool).toHaveValue('codex')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
