import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, readStyle } from '../../src/core/styles'
import { DESIGN_REDRAW_IPC, type DesignRedrawView } from '../../src/shared/stages'
import { STYLE_RUN_IPC, type StyleEdit } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { toTaskScreen, waitForTaskScreen } from './stageScreen'
import { openStage } from './w82Tabs'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, pictureTools, pythonPath, shot, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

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
  return publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: images }, draft.revision)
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
const next = (page: Page) => page.locator('.ws-next')
const status = (page: Page) => page.locator('.ws-state')
const assetSettings = (page: Page) => page.locator('[data-workspace-design] button[aria-label="설정"]')
const characterName = (page: Page) => page.locator('.ws-character-name')
async function expectBlocked(page: Page, reason: string) {
  await expect(next(page)).toHaveText('막힌 곳 보기')
  await next(page).click()
  await expect(page.locator('.ws-todo-warn')).toHaveText(reason)
}
const pickFirst = async (page: Page) => {
  const first = page.getByRole('button', { name: '시안 1', exact: true })
  await expect(first).toBeEnabled({ timeout: 60_000 })
  if (await first.getAttribute('aria-pressed') !== 'true') await first.click()
  await expect(first).toHaveAttribute('aria-pressed', 'true')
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
      return publishStyleDraft(lib, draft.draftId, { ...edit, name: '색면' }, draft.revision)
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
      await waitForTaskScreen(page, '디자인 고르기')
      const line = page.locator('.ws-character-info .asset-line')
      await characterName(page).click()
      await expect(line).toContainText('화풍 먹선 1판')
      await expect(line).toContainText('찾을 수 없음')
      await line.getByRole('button', { name: '다시 찾기' }).click()
      await expect(line).toContainText('찾을 수 없음')
      await line.getByRole('button', { name: '다른 화풍 고르기' }).click()
      await expect(line.getByLabel('다른 화풍')).toHaveValue(`${other.styleId}|1`)
      await line.getByRole('button', { name: '고르기' }).click()
      const dialog = page.getByRole('dialog', { name: '색면 1판으로 다시' })
      await expect(dialog).toContainText('먹선 1판 → 색면 1판')
      await expect(dialog.getByRole('button', { name: '이 화풍으로 다시' })).toBeEnabled()
      await dialog.getByRole('button', { name: '취소' }).click()
      await characterName(page).click()
      await pickFirst(page)
      await next(page).click()
      await expect(button(page, '대표 그림과 나란히 · 끔')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('찾을 수 없음')
      await next(page).click()
      await expectBlocked(page, '화풍 찾을 수 없음')
      await openStage(page, /^픽셀화$/)
      await expectBlocked(page, '화풍 찾을 수 없음')
      await shot(page, 'f03-missing')

      await button(page, '라이브러리').click()
      await button(page, '쥐').click()
      await waitForTaskScreen(page, '디자인 고르기')
      await characterName(page).click()
      await expect(line).toContainText('화풍 없음')
      await characterName(page).click()
      await pickFirst(page)
      await next(page).click()
      await expect(next(page)).toHaveText('이미지 개선으로')
      await expect(next(page)).toBeEnabled()
      await expect(features(page).getByRole('button', { name: '특징 더하기' })).toBeVisible()
      await expect(button(page, '대표 그림과 나란히 · 끔')).toBeDisabled()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 없음')

      await button(page, '라이브러리').click()
      await button(page, '등대지기').click()
      await waitForTaskScreen(page, '디자인 고르기')
      await characterName(page).click()
      await expect(line).toContainText('찾을 수 없음')
      await expect(line.getByRole('button', { name: '다른 화풍 고르기' })).toBeVisible()
      await characterName(page).click()
      await pickFirst(page)
      await next(page).click()
      await expect(page.locator('.redraw-toggle-wrap')).toContainText('화풍 사본 읽을 수 없음')
      await next(page).click()
      await expectBlocked(page, '화풍 사본 읽을 수 없음')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// F04 (W79F 리뷰 1·3·4·7·10·11, pxui): a 픽셀화 결과 taken after the 시안 was confirmed makes a new 디자인 판 handing that
// PNG over, and 확정 판과 견주기 shows it; an 이미지 개선 that ends (ready or failed) while its screen was left reaches the
// screen opened again; 시안 요청 waits while improving; 픽셀화 at a changed target; 나란히 and 겹쳐 보기 compare the two images.
test('F04 확정한 시안을 픽셀화 결과로 새 판, 떠났다 와도 끝난 이미지 개선, 시안 요청 잠금, 목표 바꾸기, 나란히와 겹쳐 보기', async () => {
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
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [candidate] = await readCandidates(asset)
    const request = { target, task: { kind: 'stage' }, worker: { type: 'cli', choice: { tool: 'codex' } } }
    await writeFile(join(asset.dir, 'runs', candidate.runId!, 'run.json'), JSON.stringify({
      version: 1, request, view: { ...request, runId: candidate.runId, number: 1, state: 'done', decision: 'accepted',
        progress: { done: 2, total: 2, referenceNotice: '이전 참조 안내' } }
    }))
    await pickCandidate(target, candidate.id)
    await new StageStore<PixelDocument>(asset, '01-design').commitVersion('human')
    const a = await improvedPicture(asset)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ expectedModel: 'sonnet', style: { pixelize: { waitMs: 1500 } } })
    const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const fake = await fakeStyleRuns(app)
      const page = await openPage(app)
      const reopen = async () => {
        await button(page, '라이브러리').click()
        await button(page, '초롱').click()
        await toTaskScreen(page, '디자인 고르기')
        await waitForTaskScreen(page, '디자인 고르기')
      }
      await button(page, '초롱').click()
      await toTaskScreen(page, '디자인 고르기')
      await pickFirst(page)

      // 리뷰 3·7: the 시안 request waits; the screen left and opened again gets the answer.
      await openStage(page, /^남길 특징$/)
      await expect(next(page)).toHaveText('이미지 개선으로')
      await next(page).click()
      await button(page, '이미지 개선 · AI').click()
      await expect(status(page)).toHaveText(/^개선 중/)
      await openStage(page, /^시안$/)
      await expect(button(page, '시안 다시 요청 · AI')).toBeDisabled()
      await expectBlocked(page, '이미지 개선 중')
      await reopen()
      await openStage(page, /^이미지 개선$/)
      await expect(status(page)).toHaveText(/^개선 중/)
      await fake.release({ state: 'improved', original: a, generationNotice: '추가 비용 경고' })
      await expect(status(page)).toHaveText('받기 전')
      await expect(page.locator('.ws-note')).toContainText('이전 참조 안내')
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers
        const original = handlers.get(channel)!
        ipcMain.removeHandler(channel)
        ipcMain.handleOnce(channel, () => {
          ipcMain.handle(channel, original)
          return { ok: false, error: '개선 그림 받기 오류' }
        })
      }, DESIGN_REDRAW_IPC.act)
      await next(page).click()
      await expect(page.locator('.ws-note')).toHaveText(/개선 그림 받기 오류.*추가 비용 경고/)
      await next(page).click()
      await expect(page.getByLabel('픽셀화 원본')).toHaveValue('improved')

      // 목표 바꾸기: 48×48px · 키 40px, then 픽셀화 answers at that size.
      await page.locator('header.top').getByRole('button', { name: '설정', exact: true }).click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await settings.getByLabel('기본 AI').selectOption('agy')
      await settings.getByLabel('픽셀화 모델').fill('gemini-4-neon-medium')
      await button(page, '저장').click()
      await expect(settings).toContainText('저장됨')
      await button(page, '닫기').click()

      const openSize = pictureTools(page).getByRole('button', { name: /×.*px.*키/ })
      const size = page.getByRole('dialog', { name: '크기' })
      const engine = page.getByLabel('픽셀화 AI')
      await button(page, '픽셀화 요청 · AI와 모델 고르기').click()
      await expect(engine).toBeVisible()
      await engine.selectOption('agy')
      await expect(engine.locator('option:checked')).toHaveText('agy · gemini-4-neon-medium')
      await engine.selectOption('codex')
      await page.keyboard.press('Escape')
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
      await openStage(page, /^픽셀화$/)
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
      await expect(openSize).toHaveText(/48×48px · 키 40px/)
      await next(page).click()
      await expect(status(page)).toHaveText(/^(큰 그림|격자 복원|손질 1\/1)/)
      await expect(openSize).toBeDisabled()
      await expect(status(page)).toHaveText('받기 전', { timeout: 60_000 })
      expect((await ai.styleCalls()).at(-1)).toMatchObject({ kind: 'pixelize', tool: 'claude', model: 'sonnet' })
      await expect(openSize).toBeEnabled()
      const pictures = page.locator('.dw-pictures')
      await expect(pictures.getByRole('img', { name: '픽셀화 결과' })).toBeVisible()
      const pending = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.last
      expect(pending?.targetSize).toEqual({ width: 48, height: 48, characterHeight: 40 })

      const take = button(page, '받기 · 손질로')
      const source = page.getByLabel('픽셀화 원본')
      await source.selectOption('design')
      await expect(take).toHaveCount(0)
      await expect(page.locator('.ws-note')).toContainText('원본이 바뀌었습니다.')
      await source.selectOption('improved')
      await expect(take).toBeEnabled()
      const setHeight = async (height: string) => {
        await openSize.click()
        await size.getByLabel('캐릭터 키 (px)').fill(height)
        await apply.click()
      }
      await setHeight('39')
      await expect(take).toHaveCount(0)
      await expect(page.locator('.ws-note')).toContainText('목표 크기가 바뀌었습니다.')
      await setHeight('40')
      await expect(take).toBeEnabled()

      await page.setViewportSize({ width: 1024, height: 960 })
      const tools = pictureTools(page)
      await tools.getByRole('button', { name: '겹쳐 보기', exact: true }).click()
      const layers = await pictures.locator('.dw-overlay .dw-fit-layer').evaluateAll((imgs) => imgs.map((img) => {
        const r = img.getBoundingClientRect()
        return [r.x, r.y, r.width, r.height]
      }))
      expect(layers).toHaveLength(2)
      expect(layers[0]).toEqual(layers[1])
      await tools.getByRole('button', { name: /^견줄 그림 ·/ }).click()
      await expect(tools.getByLabel('투명도')).toBeVisible()
      await tools.getByLabel('비교 방식').selectOption('나란히')
      await page.keyboard.press('Escape')
      await expect(pictures.locator('figure')).toHaveCount(2)
      await expect(page.getByLabel('투명도')).toHaveCount(0)
      await shot(page, 'f04-side')
      // 리뷰 1: 받기 confirms the same 시안 with the 픽셀화 결과 as 2판, and 픽셀 손질 gets that PNG.
      const stored = JSON.parse(await readFile(join(asset.dir, 'design-redraw.json'), 'utf8')) as {
        candidates: Record<string, { pixelization: { last: { palette: string[]; result: { hash: string; ext: 'png' } } } }>
      }
      const { palette, result } = Object.values(stored.candidates)[0].pixelization.last
      const hash = documentHash(pixelDocument(48, 48, palette, { hash: result.hash, ext: result.ext }))
      const checksFile = join(new StageStore<PixelDocument>(asset, '02-pixel').dir, 'checks', `${hash}.json`)
      await mkdir(checksFile, { recursive: true })
      try {
        await take.click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(page.locator('.ws-note')).toHaveText(/^디자인 판을 저장했습니다. 픽셀 작업본 인계를 다시 시도해 주세요.*이전 참조 안내/)
        await expect(take).toBeEnabled()
        const afterFailure = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0]
        expect(afterFailure.pixelization.last?.state).toBe('ready')
      } finally {
        await rm(checksFile, { recursive: true, force: true })
      }
      await take.click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible({ timeout: 60_000 })
      expect(await new StageStore<PixelDocument>(asset, '01-design').latestVersion()).toMatchObject({ version: 2 })
      const taken = Object.values((await redrawView(page, lib.root, asset.meta.assetId)).candidates)[0].pixelization.received
      expect(await handedHash(asset)).toBe(taken!.resultHash)
      await toTaskScreen(page, '디자인 고르기')
      await assetSettings(page).click()
      const use = page.getByRole('group', { name: '쓸 그림' })
      await use.getByRole('button', { name: /게임 크기 미리보기/ }).click()
      await expect(button(page, '현재 그림으로 디자인 확정')).toHaveCount(0)
      await use.getByRole('button', { name: /픽셀화 결과/ }).click()
      await expect(button(page, '현재 그림으로 디자인 확정')).toHaveCount(0)
      await assetSettings(page).click()

      // 리뷰 4: another 시안 has its own target, and the confirmed 2판 still shows the received pixels.
      await openStage(page, /^시안$/)
      const second = button(page, '시안 2')
      await second.click()
      await expect(second).toHaveAttribute('aria-pressed', 'true')
      await openStage(page, /^픽셀화$/)
      await expect(openSize).not.toContainText('48×48px · 키 40px')
      await pictureTools(page).getByRole('button', { name: /^판 ·/ }).click()
      await page.getByRole('button', { name: /^디자인 2판/ }).click()
      const confirmed = (await redrawView(page, lib.root, asset.meta.assetId)).confirmed['2']
      await expect(pictures.getByRole('img', { name: '디자인 2판' })).toHaveAttribute('src', confirmed.src)
      await next(page).click()
      await openStage(page, /^시안$/)
      await pickFirst(page)

      // 리뷰 3: a failure while the screen was left.
      await openStage(page, /^이미지 개선$/)
      await button(page, '다시 개선 · AI').click()
      await reopen()
      await openStage(page, /^이미지 개선$/)
      await fake.release({ state: 'draw-failed', error: 'AI 응답 없음' })
      await expect(status(page)).toHaveText('개선하지 못함')

      // A tool picked for one asset stays with it; another asset opens with the default.
      await openStage(page, /^픽셀화$/)
      await openSize.click()
      await tool.selectOption('codex')
      await apply.click()
      await reopen()
      await openStage(page, /^픽셀화$/)
      await openSize.click()
      await expect(tool).toHaveValue('codex')
      await page.keyboard.press('Escape')

      await button(page, '라이브러리').click()
      await button(page, '횃불').click()
      await pickFirst(page)
      await openStage(page, /^픽셀화$/)
      await openSize.click()
      await expect(tool).toHaveValue('claude')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
