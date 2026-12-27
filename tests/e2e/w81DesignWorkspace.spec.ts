import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { libraryPaths } from '../../src/core/library'
import { createPalette } from '../../src/core/palette'
import { importScene } from '../../src/core/methods/scene/import'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { actDesignRedraw } from '../../src/core/stages/designRedraw'
import { readCandidates } from '../../src/core/stages/state'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, saveStyle } from '../../src/core/styles'
import type { KindSettings } from '../../src/shared/kinds'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { RUN_IPC } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../src/shared/stages'
import { STYLE_RUN_IPC, type StyleEdit, type StyleRedrawRequest } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { BLUE, RED, button, cellOf, DESIGN_PICTURES, launchTaskApp, openPage, pictureTools, pythonPath, spirit, spiritImage, touchSplit, workDir } from './w74Tasks'
import { openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const next = (page: Page) => page.locator('.ws-next')
const state = (page: Page) => page.locator('.ws-state')
const design = (page: Page) => page.locator('[data-workspace-design]')
const choose = (page: Page, number = 1) => page.locator('.dw-candidates').getByRole('button', { name: `시안 ${number}`, exact: true }).click()
const settings = (page: Page) => design(page).locator('button[aria-label="설정"]')

async function redrawView(page: Page, target: StageTarget) {
  const result = await page.evaluate((value) => window.aixelDesignRedraw.read(value), target)
  if (!result.ok) throw new Error(result.error)
  return result.view
}

test('작업 화면에서 시안 비교, 개선 중단과 늦은 응답, 픽셀화 초안 받기와 복귀, 크기를 바꿔 다시 받기', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '돌쥐', request: '등불 든 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const originals = await Promise.all(['cand1.png', 'cand2.png'].map((name) => readFile(join(DESIGN_PICTURES, name))))
    const [candidate, alternate] = await appendDesignCandidates(target, originals.map((bytes) => ({ bytes })))
    const firstResult = { hash: alternate.blob, ext: 'png', name: '개선한 시안', width: alternate.width, height: alternate.height }
    const laterResult = { hash: candidate.blob, ext: 'png', width: candidate.width, height: candidate.height }
    const ai = await prepareFakeAi(workDir(fixture))
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '돌쥐').click()
      await expect(design(page)).toBeVisible()
      await app.evaluate(({ ipcMain }, channels) => {
        ipcMain.removeHandler(channels.redraw)
        ipcMain.handle(channels.redraw, () => new Promise((done) => ipcMain.once('w81:redraw', (_event, result: unknown) => done(result))))
        ipcMain.removeHandler(channels.cancelRedraw)
        ipcMain.handle(channels.cancelRedraw, () => ({ ok: true }))
      }, STYLE_RUN_IPC)
      const canvas = page.getByLabel('시안 그림 칸')
      await canvas.press('2')
      await expect(next(page)).toHaveText('시안 2로 확정')
      const request = button(page, '시안 다시 요청 · AI')
      await request.click()
      const requestText = page.getByLabel('요청 글')
      await requestText.fill('작은 등불')
      await requestText.press('1')
      await expect(next(page)).toHaveText('시안 2로 확정')
      await page.keyboard.press('Escape')
      await canvas.press('1')
      await expect(next(page)).toHaveText('시안 1로 확정')
      await expect(button(page, '현재 그림으로 디자인 확정')).toHaveCount(0)
      const tools = pictureTools(page)
      await tools.getByRole('button', { name: /^견줄 그림 ·/ }).click()
      await tools.getByLabel('비교 방식').selectOption('번갈아 보기')
      await expect(page.locator('.dw-pictures img')).toHaveAttribute('alt', '시안 1')
      await button(page, '그림 바꾸기').click()
      await expect(page.locator('.dw-pictures img')).toHaveAttribute('alt', '시안 2')
      await tools.getByRole('button', { name: '밀어 보기', exact: true }).click()
      await expect(page.getByRole('slider', { name: '밀기' })).toBeVisible()
      await next(page).click()
      await expect(page.getByRole('region', { name: '남길 특징' })).toBeVisible()

      const release = async (value: unknown) => {
        await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('w81:redraw'))).toBe(1)
        await app.evaluate(({ ipcMain }, answer) => { ipcMain.emit('w81:redraw', {}, { ok: true, value: answer }) }, value)
      }
      await expect(page.getByText(/안 보이는 특징/)).toHaveCount(0)
      expect(await new StageStore<PixelDocument>(asset, target.stageId).listVersions()).toEqual([])
      await next(page).click()
      await expect(next(page)).toHaveText('이미지 개선 · AI')
      await next(page).click()
      await release({ state: 'improved', original: firstResult })
      await expect(next(page)).toHaveText('받기 · 픽셀화로')
      await next(page).click()
      const source = page.getByLabel('픽셀화 원본')
      await expect(source).toHaveValue('improved')
      const accepted = (await redrawView(page, target)).candidates[candidate.id]?.improved
      expect(accepted?.hash).toBe(firstResult.hash)
      await openStage(page, /^이미지 개선$/)
      const improveAgain = button(page, '다시 개선 · AI')
      await improveAgain.click()
      await expect(state(page)).toContainText('개선 중')
      await button(page, '그만두기').click()
      await expect(state(page)).toContainText('그만둠')
      await release({ state: 'improved', original: { ...laterResult, name: '늦은 결과' } })
      await expect(next(page)).toHaveText('픽셀화로')
      expect((await redrawView(page, target)).candidates[candidate.id]?.improved).toEqual(accepted)
      await improveAgain.click()
      await release({ state: 'draw-failed', error: '개선 도구 응답 없음' })
      await expect(state(page)).toContainText('개선하지 못함')
      await expect(page.locator('.ws-note')).toHaveText('개선 도구 응답 없음')
      await improveAgain.click()
      await release({ state: 'improved', original: { ...laterResult, name: '버릴 시안' } })
      await expect(next(page)).toHaveText('받기 · 픽셀화로')
      await button(page, '결과 버리기').click()
      await expect(next(page)).toHaveText('픽셀화로')
      expect((await redrawView(page, target)).candidates[candidate.id]?.improved).toEqual(accepted)
      await improveAgain.click()
      await release({ state: 'improved', original: { ...laterResult, hash: 'f'.repeat(64), name: '에셋 밖 그림' } })
      await expect(state(page)).toContainText('개선하지 못함')
      await expect(page.locator('.ws-note')).toContainText('개선한 시안을 에셋에서 찾을 수 없습니다.')
      await expect(next(page)).toHaveText('픽셀화로')
      expect((await redrawView(page, target)).candidates[candidate.id]?.improved).toEqual(accepted)
      await button(page, '건너뛰기').click()
      await expect(source).toHaveValue('design')
      await settings(page).click()
      const use = design(page).getByRole('region', { name: '픽셀화', exact: true })
        .getByRole('group', { name: '쓸 그림', exact: true })
      await expect(use.getByRole('button', { name: /이 그림 그대로/ })).toBeDisabled()
      await expect(use.getByRole('button', { name: /픽셀화 결과/ })).toBeDisabled()
      await settings(page).click()

      await button(page, /^픽셀화 요청 · AI와 모델 고르기$/).click()
      await page.getByLabel('픽셀화 AI').selectOption('codex')
      await page.keyboard.press('Escape')
      await ai.setPlan({ style: { pixelize: { error: '칸 손질 도구 응답 없음' } } })
      await next(page).click()
      await expect(state(page)).toHaveText('픽셀화하지 못함', { timeout: 60_000 })
      await expect(page.locator('.ws-note')).toContainText('칸 손질 도구 응답 없음')
      await ai.setPlan({ style: { pixelize: { waitMs: 60_000 } } })
      await button(page, '픽셀화 요청 · AI').click()
      await expect(button(page, '그만두기')).toBeVisible()
      await button(page, '그만두기').click()
      await expect(state(page)).toHaveText('그만둠', { timeout: 30_000 })
      await button(page, /^픽셀화 요청 · AI와 모델 고르기$/).click()
      const engine = page.getByLabel('픽셀화 AI')
      await engine.selectOption('claude')
      await expect(engine.locator('option:checked')).toHaveText('Claude · sonnet · high')
      await engine.selectOption('codex')
      await page.keyboard.press('Escape')
      await ai.setPlan({ style: { pixelize: { waitMs: 3000 } } })
      await next(page).click()
      await expect(state(page)).toContainText('격자에 그리는 중', { timeout: 30_000 })
      await button(page, '라이브러리').click()
      await button(page, '돌쥐').click()
      await expect(source).toHaveValue('design')
      await expect(state(page)).toContainText('격자에 그리는 중')
      expect((await redrawView(page, target)).candidates[candidate.id].pixelization.running).toMatchObject({
        engine: { tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, progress: '격자에 그리는 중'
      })
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      await expect(tools.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const wipe = page.getByRole('slider', { name: '밀기' })
      await expect(wipe).toHaveValue('50')
      await wipe.press('ArrowRight')
      await expect(wipe).toHaveValue('51')
      await button(page, /^다시 픽셀화 · AI와 모델 고르기$/).click()
      await expect(page.getByLabel('픽셀화 AI')).toBeVisible()
      await expect(button(page, '결과 버리기')).toBeVisible()
      await page.keyboard.press('Escape')
      const ready = async () => {
        const r = await page.evaluate((value) => window.aixelDesignRedraw.read(value), target)
        if (!r.ok) throw new Error(r.error)
        const last = r.view.candidates[candidate.id]?.pixelization.last
        if (last?.state !== 'ready') throw new Error('받을 픽셀화 결과를 읽지 못했습니다.')
        return last
      }
      const first = await ready()
      await actDesignRedraw(target, { kind: 'decide-pixelization', candidateId: candidate.id, runId: first.runId, take: true })
      await button(page, '라이브러리').click()
      await button(page, '돌쥐').click()
      const resize = async (width: number) => {
        await button(page, /\d+×\d+/).click()
        const size = page.getByRole('dialog', { name: '크기' })
        await expect(size.getByRole('group', { name: '게임 칸', exact: true })).toHaveCount(0)
        await size.getByLabel('캔버스 가로 (px)').fill(String(width))
        await size.getByRole('button', { name: '크기 적용' }).click()
        await expect(next(page)).toHaveText('픽셀화 요청 · AI')
      }
      const versions = tools.getByRole('button', { name: /^판 ·/ })
      const openPrevious = async (result: string) => {
        await versions.click()
        await button(page, '이전 결과 열기').click()
        await expect(page.locator('.dw-pictures img')).toHaveAttribute('src', result)
        await next(page).click()
      }
      await resize(first.targetSize.width + 8)
      await openPrevious(first.result)
      await ai.setPlan({ style: { pixelize: {} } })
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      const second = await ready()
      expect(second.targetSize.width).toBe(first.targetSize.width + 8)
      await openPrevious(first.result)
      await resize(first.targetSize.width + 16)
      await openPrevious(second.result)
      await ai.setPlan({ style: { pixelize: { error: '크기를 바꾼 요청 실패' } } })
      await next(page).click()
      await expect(state(page)).toHaveText('픽셀화하지 못함', { timeout: 60_000 })
      await expect(page.locator('.ws-note')).toContainText('크기를 바꾼 요청 실패')
      await expect(next(page)).toHaveText('픽셀화 요청 · AI')
      await openPrevious(second.result)
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: 1280, height: 760 })
      await ai.setPlan({ style: { pixelize: { waitMs: 4000 } } })
      await next(page).click()
      await expect(button(page, '그만두기')).toBeVisible()
      await expect(page.locator('.ws-note')).not.toContainText('다시 픽셀화')
      for (const height of [760, 800]) {
        await page.setViewportSize({ width: 1280, height })
        await expect(versions).toBeInViewport()
        await versions.click()
        await expect(button(page, '이전 결과 열기')).toBeVisible()
        await page.keyboard.press('Escape')
      }
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      for (const height of [760, 800]) {
        await page.setViewportSize({ width: 1280, height })
        await expect(next(page)).toBeInViewport()
        await button(page, '다시 픽셀화 · AI').click({ trial: true })
      }
      await page.setViewportSize({ width: 1280, height: 760 })
      const third = await ready()
      expect(third.targetSize.width).toBe(first.targetSize.width + 16)
      expect(third.sourceKind).toBe('design')
      expect(third.draft).toBeUndefined()
      const facts = page.locator('.dw-result-facts')
      await expect(facts).toContainText(`팔레트 밖 색 · ${third.resultFacts?.outside}개`)
      await expect(facts).toContainText(`키 · ${third.resultFacts?.height}px`)
      await expect(facts).toContainText(`바닥선 · ${third.resultFacts?.bottomRow}줄`)
      await expect(facts).toBeInViewport({ ratio: 1 })
      await page.setViewportSize(viewport)
      await openPrevious(second.result)
      await next(page).click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible({ timeout: 60_000 })
      const draft = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      expect(draft.document.layers[0]).toMatchObject({ cels: { f1: { image: { hash: third.resultHash } } } })
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('남길 특징을 고쳐 개선 요청에 보내고, 손질에서 대표 그림을 본 뒤 새 화풍 판으로 다시 요청한다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C-style')
  try {
    const lib = fixture.library
    const art = await readFile(join(DESIGN_PICTURES, 'cand3.png'))
    const styleDraft = await createStyleDraft(lib)
    const edit: StyleEdit = {
      name: '먹선', description: '검은 선과 적은 명암.', paletteRef: null,
      representativeImages: await putStyleImages(lib, styleDraft, [{ bytes: art, name: '대표 시안' }]),
      pixelization: { outline: { mode: 'one-color', color: '#14121a' }, dithering: 'off', edgeMidtones: false }
    }
    const style = await publishStyleDraft(lib, styleDraft.draftId, edit, styleDraft.revision)
    const styleRef = { styleId: style.styleId, version: 1 }
    const { asset } = await createCharacter(lib.root, { name: '톨', request: '작은 톨', gameId: null, styleRef, partRig: 'biped', mannequin: false })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const { styleSnapshotId } = await pinAssetStyle(asset, styleRef)
    const [candidate] = await appendDesignCandidates(target, [{
      bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), styleSnapshotId
    }])
    const improved = await asset.blobs.put(art, 'png')
    await saveStyle(lib, style.styleId, 1, { ...edit, pixelization: { ...edit.pixelization, edgeMidtones: true } })
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)
      await page.setViewportSize({ width: 1280, height: 760 })
      await button(page, '톨').click()
      await choose(page)
      await expect(next(page)).toHaveText('시안 1로 확정')
      await next(page).click()
      await expect(page.locator('.ws-map [data-tab=features]')).toHaveAttribute('aria-current', 'step')
      await app.evaluate(({ ipcMain }, { channels, picture }) => {
        const recorded = globalThis as typeof globalThis & { redrawRequest?: StyleRedrawRequest }
        ipcMain.removeHandler(channels.suggestFeatures)
        ipcMain.handle(channels.suggestFeatures, () => ({
          ok: true, value: {
            features: [
              { id: 'eye', name: '눈', note: '얼굴 경계', box: { x: 40, y: 15, width: 15, height: 8 } },
              { id: 'key', name: '열쇠', note: '고리 · 이빨 둘', box: { x: 60, y: 50, width: 30, height: 12 } }
            ],
            warnings: []
          }
        }))
        ipcMain.removeHandler(channels.redraw)
        ipcMain.handle(channels.redraw, (_event, request: StyleRedrawRequest) => {
          recorded.redrawRequest = request
          return { ok: true, value: { state: 'improved', original: picture } }
        })
      }, { channels: STYLE_RUN_IPC, picture: { ...improved, name: '개선한 시안', width: 768, height: 768 } })
      const features = page.getByRole('region', { name: '남길 특징', exact: true })
      const names = features.locator('.redraw-feature-name')
      const suggest = features.getByRole('button', { name: '제안 받기' })
      await expect(page.getByText('특징 목록', { exact: true })).toBeInViewport({ ratio: 1 })
      await expect(suggest).toBeInViewport({ ratio: 1 })
      await suggest.click()
      await expect(names).toHaveText(['눈', '열쇠'])
      await expect(features.getByRole('button', { name: '열쇠 옮기기' })).toBeInViewport({ ratio: 1 })
      await expect(page.locator('.redraw-feature-number')).toHaveText(['1', '2'])
      await expect(features).toContainText('고리 · 이빨 둘')
      await features.getByRole('button', { name: '열쇠 빼기' }).click()
      await expect(features).toContainText('1 · 빠짐 1')
      await features.getByRole('button', { name: '열쇠 되살리기' }).click()
      await expect(features).not.toContainText('빠짐')
      const drawBox = async (left: number, top: number) => {
        const image = page.getByAltText('시안 1과 남길 특징')
        await expect(image).toBeVisible()
        await image.scrollIntoViewIfNeeded()
        const box = (await image.boundingBox())!
        await page.mouse.move(box.x + box.width * left, box.y + box.height * top)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width * (left + 0.2), box.y + box.height * (top + 0.15), { steps: 4 })
        await page.mouse.up()
      }
      await features.getByRole('button', { name: '특징 더하기' }).click()
      await features.getByLabel('새 특징 이름').fill('장화')
      await drawBox(0.3, 0.7)
      await features.getByRole('button', { name: '새 특징 끝' }).click()
      await expect(names).toHaveText(['눈', '열쇠', '장화'])
      await features.getByRole('button', { name: '눈 옮기기' }).click()
      await drawBox(0.45, 0.25)
      await features.getByRole('button', { name: '눈 끝' }).click()
      await expect.poll(async () => (await redrawView(page, target)).candidates[candidate.id]?.features?.[0]?.box.x).toBeGreaterThan(0.4)
      await next(page).click()
      await expect(next(page)).toHaveText('이미지 개선 · AI')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀화로')
      const sent = await app.evaluate(() => (globalThis as typeof globalThis & { redrawRequest?: StyleRedrawRequest }).redrawRequest)
      expect(sent?.candidateId).toBe(candidate.id)
      expect(sent?.features.map(({ name }) => name)).toEqual(['눈', '열쇠', '장화'])
      expect(sent?.features[0].box.x).toBeGreaterThan(candidate.width * 0.4)
      expect(sent?.features[1].box).toEqual({ x: 60, y: 50, width: 30, height: 12 })
      expect(sent?.features[2].box.y).toBeGreaterThan(candidate.height * 0.65)
      expect(Object.values(sent!.features[2].box).every(Number.isInteger)).toBe(true)
      const boxes = page.locator('.dw-improve-features .redraw-box')
      await expect(boxes).toHaveCount(3)
      for (const box of await boxes.all()) await expect(box).toBeInViewport({ ratio: 1 })
      const improvedPicture = page.getByAltText('개선한 시안', { exact: true })
      await expect(improvedPicture).toBeInViewport()
      const gamePreview = page.locator('aside[aria-label="게임 크기"] img').first()
      await expect(gamePreview).toBeVisible()
      const improvedSrc = await improvedPicture.getAttribute('src')
      expect(improvedSrc).not.toBe(await page.getByAltText('시안 1과 남길 특징').getAttribute('src'))
      await expect(gamePreview).toHaveAttribute('src', improvedSrc!)

      await next(page).click()
      await expect(page.getByLabel('픽셀화 원본')).toHaveValue('improved')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      await next(page).click()
      const picture = page.locator('.dw-touch-canvas img').first()
      await expect(picture).toBeVisible()
      const representative = page.getByAltText('대표 그림 대표 시안')
      await expect(representative).toBeHidden()
      await button(page, '대표 그림과 나란히').click()
      await expect(representative).toBeVisible()
      await expect(picture).toBeVisible()
      const workBox = (await picture.boundingBox())!
      expect((await representative.boundingBox())!.x).toBeGreaterThanOrEqual(workBox.x + workBox.width)
      await expect(page.locator('.redraw-style-column')).toContainText('대표 그림 · 먹선 1판')

      await app.evaluate(({ ipcMain }, channel) => {
        const recorded = globalThis as typeof globalThis & { restyleStarts?: number }
        recorded.restyleStarts = 0
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => {
          recorded.restyleStarts = (recorded.restyleStarts ?? 0) + 1
          return { ok: true, message: '시안 요청을 보냈습니다.', run: null }
        })
      }, RUN_IPC.start)
      await openStage(page, /^시안$/)
      await page.locator('.ws-character-name').click()
      await button(page, '새 판으로 다시').click()
      const dialog = page.getByRole('dialog', { name: '먹선 2판으로 다시' })
      await expect(dialog).toContainText('1판 → 2판 · 경계 중간색 안 씀 → 씀')
      await dialog.getByRole('button', { name: '새 판으로 다시' }).click()
      await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { restyleStarts?: number }).restyleStarts)).toBe(1)
      const view = await redrawView(page, target)
      expect(view.style?.version).toBe(2)
      expect(view.candidates[candidate.id]?.style?.version).toBe(1)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('확정한 3D 렌더의 방향을 기존 시안에 넣고 기존 확정 판은 보존한다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  registerBuiltinMethods()
  test.setTimeout(120_000)
  const fixture = await prepareTaskFixture('W81C-render')
  try {
    const lib = fixture.library
    const model = await importScene(lib, { name: '렌더 원본', file: resolve('tests/fixtures/m9-3d/Kenney-character-a.glb'), baseDirection: 'e' })
    const styleDraft = await createStyleDraft(lib)
    const art = join(DESIGN_PICTURES, 'cand3.png')
    const representativeImages = await putStyleImages(lib, styleDraft, [{ bytes: await readFile(art), name: '대표 시안' }])
    const edit = {
      name: '먹선', description: '검은 선과 적은 명암.', representativeImages, paletteRef: null,
      pixelization: { outline: { mode: 'one-color' as const, color: '#14121a' }, dithering: 'off' as const, edgeMidtones: false }
    }
    const style = await publishStyleDraft(lib, styleDraft.draftId, edit, styleDraft.revision)
    const { asset } = await createCharacter(lib.root, { name: '대상 캐릭터', request: '등불 든 돌쥐', gameId: null, styleRef: { styleId: style.styleId, version: 1 } })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [original] = await appendDesignCandidates(target, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')) }])
    await confirmStage(target, (await pickCandidate(target, original.id)).draft!.documentHash)
    const store = new StageStore<PixelDocument>(asset, target.stageId)
    const oldHash = (await store.readVersion(1)).documentHash
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { redraw: { png: art }, pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '렌더 원본').click()
      await button(page, '기본값으로 렌더까지').click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 30_000 })
      await button(page, '받기').click()
      await button(page, '1판으로 확정').click()
      await expect(page.locator('.ws-state')).toHaveText('1판 확정')
      const render = await new StageStore<SceneDocument>(model, SCENE_STAGES.render).readVersion(1)
      const cut = render.document.render!.pictureSet.directions.find(({ id }) => id === 'w')!.frames[0]
      await button(page, '라이브러리').click()
      await button(page, '대상 캐릭터').click()
      await openStage(page, /^시안/)
      await button(page, '3D 렌더').click()
      await expect(page.getByRole('region', { name: '3D 렌더에서 시안 추가' })).toBeVisible()
      await page.getByRole('region', { name: '3D 렌더에서 시안 추가' }).getByLabel('3D 렌더', { exact: true }).selectOption(model.meta.assetId)
      await page.getByLabel('렌더 방향').selectOption('w')
      await expect(page.getByAltText('고른 3D 렌더 컷')).toBeVisible()
      await button(page, '렌더를 시안으로 추가').click()
      await expect(page.locator('.dw-candidates figure')).toHaveCount(2)
      const [, added] = await readCandidates(asset)
      expect(added.blob).toBe(cut.blob.hash)
      expect(added.inputs).toMatchObject([{ slot: 'design', assetId: model.meta.assetId, stageId: SCENE_STAGES.render, version: 1, hash: render.documentHash, pick: { design: { direction: 'w', frame: 0 } } }])
      expect(await store.listVersions()).toEqual([1])
      expect((await store.readVersion(1)).documentHash).toBe(oldHash)
      await button(page, '라이브러리').click()
      const updated = await saveStyle(lib, style.styleId, 1, {
        ...edit, description: '두꺼운 선과 단색.',
        pixelization: { ...edit.pixelization, outline: { mode: 'one-color', color: '#333333' } }
      })
      await actDesignRedraw(target, { kind: 'restyle', styleRef: { styleId: style.styleId, version: updated.version } })
      await button(page, '대상 캐릭터').click()
      await choose(page, 2)
      const info = page.locator('.ws-info')
      await expect(info).toContainText('3D 렌더 「렌더 원본」 1판 · w · 1번째 컷')
      await expect(info).toContainText('먹선 1판')
      const versionMenu = pictureTools(page).getByRole('button', { name: /^판 ·/ })
      await button(page, '지우개').click()
      const eraser = page.getByLabel('시안 2 지우개')
      const rect = (await eraser.boundingBox())!
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await page.mouse.down()
      await page.mouse.move(rect.x + rect.width / 2 + 10, rect.y + rect.height / 2)
      await page.mouse.up()
      await expect(button(page, '되돌리기')).toBeEnabled()
      await versionMenu.click()
      page.once('dialog', (dialog) => void dialog.dismiss())
      await button(page, /^디자인 1판/).click()
      await expect(info).toContainText('렌더 원본')
      await expect(button(page, '되돌리기')).toBeEnabled()
      await page.keyboard.press('Escape')
      page.once('dialog', (dialog) => void dialog.accept())
      await button(page, '그만두기').click()
      await versionMenu.click()
      await button(page, /^디자인 1판/).click()
      await expect(info).toContainText('시안 1')
      await expect(info).not.toContainText('렌더 원본')
      await next(page).click()
      await next(page).click()
      await next(page).click()
      await expect(next(page)).toHaveText('이미지 개선 · AI')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀화로', { timeout: 30_000 })
      const redraw = (await ai.styleCalls()).find(({ kind }) => kind === 'redraw')
      expect(redraw?.prompt).toContain(edit.description)
      expect(redraw?.prompt).not.toContain('두꺼운 선과 단색.')
      expect(redraw?.images).toHaveLength(2)
      await next(page).click()
      const source = page.getByLabel('픽셀화 원본')
      await expect(source).toHaveValue('improved')
      await source.selectOption('design')
      await expect(source.locator('option:checked')).toContainText('렌더 원본')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      const pixelize = (await ai.styleCalls()).find(({ kind }) => kind === 'pixelize')
      expect(pixelize?.prompt).toContain('#14121a')
      expect(pixelize?.prompt).not.toContain('#333333')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

for (const { camera, view, directions, picked } of [
  { camera: 'side', view: 'side', directions: ['single'], picked: 'single' },
  { camera: 'top-down', view: 'top', directions: ['e', 's', 'n', 'w'], picked: 'n' },
  { camera: 'quarter', view: 'top', directions: ['se', 'ne', 'sw', 'nw'], picked: 'nw' }
] as const) {
  test(`B10 ${camera} 게임 프로필의 3D 렌더를 시안에서 골라 픽셀 손질로 인계한다`, async () => {
    test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
    test.setTimeout(120_000)
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture(`B10-source-${camera}`)
    try {
      const lib = fixture.library
      await writeFile(join(libraryPaths.profiles(lib.root), `${camera}.json`), JSON.stringify({
        schemaVersion: 1, gameId: camera, version: 1, view, camera, referenceHeight: 32,
        tileSize: null, palette: null, style: null, characters: [], items: []
      }))
      const model = await importScene(lib, { name: '게임용 렌더', file: resolve('tests/fixtures/m9-3d/Kenney-character-a.glb'), profileId: camera })
      const { asset } = await createCharacter(lib.root, { name: '게임용 캐릭터', request: '등불 든 돌쥐', gameId: camera })
      expect(asset.meta.profile).toEqual({ gameId: camera, version: 1 })
      const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
      const designStore = new StageStore<PixelDocument>(asset, target.stageId)
      const ai = await prepareFakeAi(workDir(fixture))
      await ai.setPlan({ style: { pixelize: {} } })
      const app = await launchTaskApp(fixture.userData, lib.root, ai.env)
      try {
        const page = await openPage(app)
        await button(page, '게임용 렌더').click()
        await button(page, '기본값으로 렌더까지').click()
        await expect(button(page, '받기')).toBeEnabled({ timeout: 30_000 })
        await button(page, '받기').click()
        await button(page, '1판으로 확정').click()
        await expect(state(page)).toHaveText('1판 확정')
        const render = await new StageStore<SceneDocument>(model, SCENE_STAGES.render).readVersion(1)
        const cut = render.document.render!.pictureSet.directions.find(({ id }) => id === picked)!.frames[0]

        await button(page, '라이브러리').click()
        await button(page, '게임용 캐릭터').click()
        await button(page, '3D 렌더').click()
        const picker = page.getByRole('region', { name: '3D 렌더에서 시안 추가' })
        await picker.getByLabel('3D 렌더', { exact: true }).selectOption(model.meta.assetId)
        const direction = picker.getByLabel('렌더 방향')
        await expect(direction.locator('option')).toHaveCount(directions.length)
        expect(await direction.locator('option').evaluateAll(options => options.map(option => option.getAttribute('value')))).toEqual(directions)
        await direction.selectOption(picked)
        await picker.getByLabel('렌더 컷').selectOption('0')
        await expect(page.getByAltText('고른 3D 렌더 컷')).toBeVisible()
        await button(page, '렌더를 시안으로 추가').click()
        await choose(page)
        await expect(next(page)).toHaveText('시안 1로 확정')
        const source = `3D 렌더 「게임용 렌더」 1판 · ${picked} · 1번째 컷`
        await expect(page.locator('.ws-info')).toContainText(source)
        const [candidate] = await readCandidates(asset)
        expect(candidate.blob).toBe(cut.blob.hash)
        expect(candidate.inputs).toMatchObject([{ assetId: model.meta.assetId, pick: { design: { direction: picked, frame: 0 } } }])

        await next(page).click()
        await button(page, '건너뛰기').click()
        const pixelSource = page.getByLabel('픽셀화 원본')
        await expect(pixelSource.locator('option:checked')).toContainText(source)
        expect(await designStore.listVersions()).toEqual([])
        await next(page).click()
        await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
        const result = (await redrawView(page, target)).candidates[candidate.id].pixelization.last
        expect(result).toMatchObject({ state: 'ready', sourceKind: 'design' })
        if (result?.state !== 'ready') throw new Error('받을 픽셀화 결과가 없습니다.')
        await next(page).click()
        await expect(page.locator('[data-workspace-touch]')).toBeVisible({ timeout: 60_000 })
        expect(await designStore.listVersions()).toEqual([1])
        const draft = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
        expect(draft.document.layers[0]).toMatchObject({ cels: { f1: { image: { hash: result.resultHash } } } })
      } finally {
        await app.close()
      }
    } finally {
      await fixture.dispose()
    }
  })
}

test('아이템·소품·그림 이펙트에서 종류별 크기로 픽셀화해 첫 컷을 받는다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C-kinds')
  try {
    const { root } = fixture.library
    const samples: { name: string; settings: KindSettings; size: RegExp }[] = [
      { name: '열쇠', settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } }, size: /캔버스 32×32px/ },
      { name: '나무통', settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0,
        view: 'side', light: null, exitFrame: false } }, size: /바닥선/ },
      { name: '불꽃', settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: true } },
        size: /프레임 32×32px · 첫 컷/ }
    ]
    const sourceName = '「마을 입구에 오래 놓여 있던 참나무 통의 원본 그림」 디자인 12판'
    const palette = await createPalette(fixture.library, '마을 팔레트'.repeat(10), ['#14121a', '#c0602e', '#3a3355'])
    const bytes = await readFile(join(DESIGN_PICTURES, 'cand1.png'))
    const targets = await Promise.all(samples.map(async ({ name, settings, size }) => {
      const { asset } = await createKindAsset({ root, name, request: `작은 ${name}`, gameId: null, settings,
        ...(settings.kind === 'prop' && { palette: { paletteId: palette.paletteId, version: palette.version } }) })
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      const [candidate] = await appendDesignCandidates(target, [{ bytes, ...(settings.kind === 'prop' && { tool: 'asset', note: sourceName }) }])
      return { name, size, asset, target, candidate, kind: settings.kind }
    }))
    const improved = blankImage(256, 256)
    for (let y = 48; y < 208; y++) for (let x = 80; x < 176; x++) setPixel(improved, x, y, y < 96 ? '#c0602e' : '#3a3355')
    const improvement = join(workDir(fixture), 'improved.png')
    await writeFile(improvement, encodePng(improved))
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { redraw: { png: improvement }, pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      for (const { name, size, asset, target, candidate, kind } of targets) {
        await button(page, name).click()
        await expect(design(page)).toBeVisible()
        await choose(page)
        await next(page).click()
        const toolbar = page.getByRole('toolbar')
        if (kind === 'item') {
          await next(page).click()
          await expect(next(page)).toHaveText('개선한 시안 받기', { timeout: 30_000 })
          await next(page).click()
          const source = page.getByLabel('픽셀화 원본')
          await expect(source).toHaveValue('improved')
          await source.selectOption('design')
          await expect(source).toHaveValue('design')
          await source.selectOption('improved')
          await expect(source).toHaveValue('improved')
        } else {
          await button(page, '건너뛰기').click()
        }
        await expect(toolbar).toContainText(size)
        await expect(toolbar.getByLabel('픽셀화 AI').locator('option:checked')).toHaveText(/^Codex/)
        if (kind === 'prop') {
          await page.setViewportSize({ width: 1280, height: 760 })
          await toolbar.getByLabel('픽셀화 AI').selectOption('codex')
          await ai.setPlan({ style: { pixelize: { error: '팔레트를 적용하지 못했습니다. AI 응답을 재확인하세요.' } } })
          await next(page).click()
          const status = page.locator('.ws-status')
          await expect(status.locator('.ws-note')).toContainText('AI 응답을 재확인하세요.', { timeout: 30_000 })
          const { last, received } = (await redrawView(page, target)).candidates[candidate.id]!.pixelization
          expect([last?.state, received]).toEqual(['failed', null])
          await expect(status.locator('.ws-info')).toContainText(palette.name)
          expect(await status.evaluate((row, name) => {
            const note = row.querySelector('.ws-note')!
            const info = row.querySelector('.ws-info')!
            return { noteFits: note.scrollWidth === note.clientWidth, footerFits: row.scrollWidth === row.clientWidth,
              names: info.textContent?.split(name).length }
          }, palette.name)).toEqual({ noteFits: true, footerFits: true, names: 2 })
        }
        await ai.setPlan({ style: { pixelize: { waitMs: 700 } } })
        await next(page).click()
        await expect(page.locator('header.top')).toContainText('격자에 그리는 중')
        await expect(next(page)).toHaveText(/^받기 · /, { timeout: 30_000 })
        if (kind === 'prop') {
          await page.setViewportSize({ width: 2048, height: 900 })
          const source = page.getByLabel('픽셀화 원본')
          await expect(source).toHaveAttribute('title', sourceName)
          await expect.poll(() => source.evaluate((node: HTMLSelectElement) => {
            const style = getComputedStyle(node)
            const text = document.createElement('canvas').getContext('2d')!
            text.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
            const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 12
            return text.measureText(node.selectedOptions[0].text).width <= available + 1
          })).toBe(true)
          await page.getByLabel('비교 방식').selectOption('번갈아 보기')
          await page.setViewportSize({ width: 2800, height: 900 })
          const large = await page.addStyleTag({ content: '.dw .ws-bar-tools { font-size: 20px; }' })
          const engine = toolbar.getByLabel('픽셀화 AI')
          await expect(engine).toHaveCSS('font-size', '20px')
          const tab = toolbar.locator('.ws-tab:not([aria-current="step"])').first()
          await expect(tab).toBeVisible()
          await tab.focus()
          await expect(tab).toBeFocused()
          await page.setViewportSize({ width: 1280, height: 760 })
          await expect(toolbar.locator('.ws-task')).toBeFocused()
          if (process.env.W97_WALK_SHOTS) await page.screenshot({ path: join(process.env.W97_WALK_SHOTS, 'prop-large.png'), scale: 'css' })
          await expect(engine).toBeInViewport({ ratio: 1 })
          await expect.poll(() => toolbar.locator('.ws-state').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
          await expect.poll(() => toolbar.locator('.ws-bar-tools').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
          await expect.poll(() => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
          await button(page, '그림 바꾸기').click({ trial: true })
          await large.evaluate((node) => node.parentNode?.removeChild(node))
        }
        await next(page).click()
        const store = new StageStore<PixelDocument>(asset, target.stageId)
        await expect.poll(() => store.listVersions()).toEqual([1])
        const view = await redrawView(page, target)
        const confirmed = view.confirmed['1']
        expect(confirmed).toMatchObject({ width: 32, height: 32 })
        const record = view.candidates[candidate.id]
        expect(record?.pixelization.received?.runId).toBe(confirmed.runId)
        if (kind === 'item') {
          expect(record?.improved?.hash).toBeDefined()
          expect(record?.pixelization.received?.sourceHash).toBe(record?.improved?.hash)
        }
        await expect(design(page)).not.toBeVisible()
        await button(page, '라이브러리').click()
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('아이템을 받은 픽셀화 결과로 2판, 시안 그대로 3판을 확정하고 앞선 판을 보존한다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C-kind-versions')
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '방패', request: '작은 방패', gameId: null,
      settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const originals = ['#8a3850', '#355e76'].map((color) => {
      const image = blankImage(32, 32)
      for (let y = 4; y < 28; y++) for (let x = 6; x < 26; x++) setPixel(image, x, y, color)
      return encodePng(image)
    })
    const [candidate] = await appendDesignCandidates(target, originals.map((bytes) => ({ bytes })))
    const store = new StageStore<PixelDocument>(asset, target.stageId)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '방패').click()
      await choose(page)
      const confirm = async (version: number) => {
        await button(page, '현재 그림으로 디자인 확정').click()
        await expect.poll(() => store.listVersions()).toEqual(Array.from({ length: version }, (_, i) => i + 1))
      }
      await confirm(1)
      const first = (await store.readVersion(1)).documentHash
      await openStage(page, /^시안$/)
      const stageMenu = page.locator('.ws-task')
      const previous = page.getByRole('menu', { name: '단계', exact: true }).getByRole('group', { name: '앞선 판', exact: true })
      await stageMenu.click()
      await expect(previous).toContainText('디자인 1판')
      const listPosition = await previous.boundingBox()
      await stageMenu.click()
      await choose(page, 2)
      await expect(page.locator('.dw-candidates').getByRole('button', { name: '시안 2', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await stageMenu.click()
      await expect(previous).toContainText('디자인 1판')
      expect(await previous.boundingBox()).toEqual(listPosition)
      await stageMenu.click()
      await choose(page)
      await expect(page.locator('.dw-candidates').getByRole('button', { name: '시안 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await openStage(page, /^픽셀화$/)
      await expect(next(page)).toHaveText('픽셀화 요청')
      expect(await page.getByLabel('픽셀화 원본').getAttribute('title')).toBe('시안 1')
      await next(page).click()
      expect((await store.readDraft())?.origin?.candidateId).toBe(candidate.id)
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 60_000 })
      const ready = (await redrawView(page, target)).candidates[candidate.id]?.pixelization.last
      if (ready?.state !== 'ready') throw new Error('받을 픽셀화 결과를 읽지 못했습니다.')
      // 확정에 실패했을 때처럼, 받기만 끝난 상태를 만든다.
      const taken = await page.evaluate(({ target, candidateId, runId }) =>
        window.aixelDesignRedraw.act(target, { kind: 'decide-pixelization', candidateId, runId, take: true }),
      { target, candidateId: candidate.id, runId: ready.runId })
      expect(taken.ok).toBe(true)
      expect(await store.listVersions()).toEqual([1])
      await confirm(2)
      const second = (await store.readVersion(2)).documentHash
      expect((await redrawView(page, target)).confirmed['2']?.runId).toBe(ready.runId)
      await settings(page).click()
      const use = design(page).getByRole('region', { name: '쓸 그림', exact: true })
        .getByRole('group', { name: '쓸 그림', exact: true })
      await expect(use.getByRole('button', { name: /픽셀화 결과/ })).toHaveAttribute('aria-pressed', 'true')
      await use.getByRole('button', { name: /이 그림 그대로/ }).click()
      await expect(use.getByRole('button', { name: /이 그림 그대로/ })).toHaveAttribute('aria-pressed', 'true')
      await settings(page).click()
      await confirm(3)
      const view = await redrawView(page, target)
      expect(view.confirmed['3']).toBeUndefined()
      expect(view.confirmed['2']?.runId).toBe(ready.runId)
      expect((await store.readVersion(1)).documentHash).toBe(first)
      expect((await store.readVersion(2)).documentHash).toBe(second)
      await openStage(page, /^디자인 1판$/)
      await expect(state(page)).toHaveText('디자인 1판')
      await openStage(page, /^디자인 2판$/)
      await expect(page.locator('.dw-pictures img')).toHaveAttribute('src', view.confirmed['2'].src)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('받은 뒤에도 같은 시안으로 다시 픽셀화하고, 전 결과는 앞선 판으로 남긴다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W174-again')
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '방패', request: '작은 방패', gameId: null,
      settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    await appendDesignCandidates(target, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')) }])
    const store = new StageStore<PixelDocument>(asset, target.stageId)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '방패').click()
      await choose(page)
      await openStage(page, /^픽셀화$/)
      const again = button(page, '다시 픽셀화')
      await expect(again).toBeDisabled()
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 60_000 })
      await next(page).click()
      await expect.poll(() => store.listVersions()).toEqual([1])
      const first = await store.readVersion(1)
      const before = (await redrawView(page, target)).confirmed['1']

      await expect(design(page)).toHaveCount(0)
      await page.locator('.strip-box').filter({ hasText: '디자인' }).click()
      await openStage(page, /^픽셀화$/)
      await expect(next(page)).toHaveText('손질 열기')
      await ai.setPlan({ style: { pixelize: { cells: [{ x: 16, y: 16, after: '#4ba3ff' }] } } })
      await expect(again).toBeEnabled()
      await again.click()
      await expect(next(page)).toHaveText('받기 · 픽셀 단계로', { timeout: 60_000 })
      await next(page).click()
      await expect.poll(() => store.listVersions()).toEqual([1, 2])
      const view = await redrawView(page, target)
      expect(view.confirmed['1']).toEqual(before)
      expect(view.confirmed['2'].runId).not.toBe(before.runId)
      expect(view.confirmed['2'].src).not.toBe(before.src)
      expect((await store.readVersion(1)).documentHash).toBe(first.documentHash)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('손질에서 고른 대로 받으면 화면에 보인 파란 칸이 저장된다', () => checkTouchResult('picks'))
test('손질에서 모두 받으면 화면에 보인 투명 칸이 저장된다', () => checkTouchResult('all'))

async function checkTouchResult(choice: 'picks' | 'all') {
  test.skip(!pythonPath, '픽셀 손질 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C-touch')
  try {
    const { root } = fixture.library
    const { asset } = await spirit(root)
    const touch = new StageStore<PixelDocument>(asset, PIXEL_CHARACTER_BASE[3])
    const ai = await prepareFakeAi(workDir(fixture))
    const account = ai.env.CODEX_HOME
    const cell = { x: 20, y: 25 }
    await ai.setPlan({
      edits: [[{ ...cell, before: RED, after: null }]], waitAfterFirstMs: 5000,
      expectedModel: 'fake-touch', expectedAccount: account
    })
    const app = await launchTaskApp(fixture.userData, root, ai.env, {
      runDefaults: { codex: { account, model: null }, claude: { account: null, model: null } }
    })
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await expect(next(page)).toHaveText('픽셀 손질 확정', { timeout: 60_000 })
      await next(page).click()
      await expect.poll(() => touch.listVersions()).toEqual([1])
      await button(page, '손질 다시 요청').click()
      await page.getByLabel('실행할 AI').selectOption('codex')
      await page.getByLabel('모델', { exact: true }).fill('fake-touch')
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('몸 가운데 한 칸 지우기')
      await button(page, 'Codex에 다시 요청').click()
      await expect(button(page, '멈추기')).toBeVisible({ timeout: 30_000 })
      const draft = await touch.readDraft()
      const image = spiritImage([[3, 3], [6, 6]])
      setPixel(image, cell.x, cell.y, BLUE)
      await touch.replaceDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', draft.origin!, draft)
      await button(page, '픽셀 손질로 돌아가기').click()
      const clash = page.getByRole('region', { name: '겹친 칸' })
      await expect(clash).toContainText('겹친 칸 1개', { timeout: 30_000 })
      await touchSplit(page)
      const pictureCell = (label: string) =>
        page.locator('.pic-half', { hasText: label }).locator('img.px').evaluate(async (img: HTMLImageElement, { x, y }) => {
          await img.decode()
          const canvas = document.createElement('canvas')
          canvas.width = img.naturalWidth
          canvas.height = img.naturalHeight
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('비교 그림을 읽을 캔버스가 없습니다.')
          ctx.drawImage(img, 0, 0)
          const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data
          return a === 0 ? null : '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
        }, cell)
      await expect.poll(() => pictureCell('지금 작업본')).toBe(BLUE)
      const comparison = pictureTools(page)
      await comparison.getByRole('button', { name: /^견줄 그림 ·/ }).click()
      await comparison.getByRole('button', { name: '요청 당시', exact: true }).click()
      await expect.poll(() => pictureCell('요청 당시')).toBe(RED)
      const label = choice === 'picks' ? '고른 대로 받은 뒤' : '모두 덮어쓴 뒤'
      await page.getByLabel('받은 뒤 그림').selectOption(choice)
      await expect(next(page)).toHaveText(choice === 'picks' ? '고른 대로 받기' : '모두 받기')
      if (choice === 'picks') {
        await expect(next(page)).toBeDisabled()
        const keep = clash.getByRole('button', { name: '내 칠 유지', exact: true })
        await keep.click()
        await expect(keep).toHaveAttribute('aria-pressed', 'true')
      }
      await expect(next(page)).toBeEnabled()
      await expect.poll(() => pictureCell(label)).toBe(choice === 'picks' ? BLUE : null)
      const shown = await pictureCell(label)
      await next(page).click()
      await expect(clash).toHaveCount(0)
      expect(await cellOf(asset, (await touch.readDraft()).document, cell.x, cell.y)).toBe(shown)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}
