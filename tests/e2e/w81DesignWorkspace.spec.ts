import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { encodePng, setPixel } from '../../src/core/png'
import { importScene } from '../../src/core/methods/scene/import'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { actDesignRedraw } from '../../src/core/stages/designRedraw'
import { readCandidates } from '../../src/core/stages/state'
import { createStyleDraft, publishStyleDraft, putStyleImages, saveStyle } from '../../src/core/styles'
import type { KindSettings } from '../../src/shared/kinds'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { STYLE_RUN_IPC } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { BLUE, RED, button, cellOf, DESIGN_PICTURES, launchTaskApp, openPage, pythonPath, spirit, spiritImage, workDir } from './w74Tasks'

const next = (page: Page) => page.locator('.ws-next')
const state = (page: Page) => page.locator('.ws-state')
const design = (page: Page) => page.locator('[data-workspace-design]')
const choose = (page: Page, number = 1) => page.locator('.dw-candidates').getByRole('button', { name: `시안 ${number}`, exact: true }).click()

test('작업 화면에서 시안 비교, 개선 중단과 늦은 응답, 픽셀화 실패와 복귀, 크기를 바꿔 다시 받기', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '돌쥐', request: '등불 든 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const originals = await Promise.all(['cand1.png', 'cand2.png'].map((name) => readFile(join(DESIGN_PICTURES, name))))
    const [candidate] = await appendDesignCandidates(target, originals.map((bytes) => ({ bytes })))
    const late = await asset.blobs.put(originals[1], 'png')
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
      await choose(page)
      const compare = page.getByLabel('비교 방식')
      await compare.selectOption('번갈아 보기')
      await expect(page.locator('.dw-canvas img')).toHaveAttribute('alt', '시안 1')
      await button(page, '그림 바꾸기').click()
      await expect(page.locator('.dw-canvas img')).toHaveAttribute('alt', '시안 2')
      await compare.selectOption('밀어 보기')
      await expect(page.getByRole('slider', { name: '밀기' })).toBeVisible()
      await next(page).click()
      await expect(page.getByRole('region', { name: '남길 특징' })).toBeVisible()

      const release = async (value: unknown) => {
        await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('w81:redraw'))).toBe(1)
        await app.evaluate(({ ipcMain }, answer) => { ipcMain.emit('w81:redraw', {}, { ok: true, value: answer }) }, value)
      }
      await next(page).click()
      await expect(state(page)).toContainText('이미지 개선 중')
      await button(page, '그만두기').click()
      await expect(state(page)).toContainText('이미지 개선 그만둠')
      await release({ state: 'improved', original: { ...late, name: '늦은 결과', width: 256, height: 256 } })
      await expect(next(page)).toHaveText('이미지 개선')
      await next(page).click()
      await release({ state: 'draw-failed', error: '개선 도구 응답 없음' })
      await expect(state(page)).toContainText('이미지 개선하지 못함')
      await next(page).click()
      await release({ state: 'improved', original: { ...late, name: '개선한 시안', width: 256, height: 256 } })
      await expect(next(page)).toHaveText('개선한 시안 받기')
      await next(page).click()
      const source = page.getByLabel('픽셀화 원본')
      await expect(source).toHaveValue('improved')
      await source.selectOption('design')

      await ai.setPlan({ style: { pixelize: { error: '칸 손질 도구 응답 없음' } } })
      await next(page).click()
      await expect(state(page)).toHaveText('픽셀화하지 못함', { timeout: 60_000 })
      await expect(page.getByText('칸 손질 도구 응답 없음', { exact: false }).first()).toBeVisible()
      await ai.setPlan({ style: { pixelize: { waitMs: 3000 } } })
      await next(page).click()
      await expect(next(page)).toHaveText('픽셀화 중')
      await button(page, '라이브러리').click()
      await button(page, '돌쥐').click()
      await expect(source).toHaveValue('design')
      await expect(next(page)).toHaveText('받기 · 픽셀 손질로', { timeout: 60_000 })
      await expect(page.getByLabel('비교 방식')).toHaveValue('밀어 보기')
      const wipe = page.getByRole('slider', { name: '밀기' })
      await expect(wipe).toHaveValue('50')
      await wipe.press('ArrowRight')
      await expect(wipe).toHaveValue('51')
      await button(page, '결과 더').click()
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
        await expect(next(page)).toHaveText('픽셀화 요청')
      }
      const openPrevious = async (result: string) => {
        await button(page, '이전 결과 열기').click()
        await expect(page.locator('.dw-canvas img')).toHaveAttribute('src', result)
        await next(page).click()
      }
      await resize(first.targetSize.width + 8)
      await openPrevious(first.result)
      await ai.setPlan({ style: { pixelize: {} } })
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 손질로', { timeout: 60_000 })
      const second = await ready()
      expect(second.targetSize.width).toBe(first.targetSize.width + 8)
      await openPrevious(first.result)
      await resize(first.targetSize.width + 16)
      await openPrevious(second.result)
      await ai.setPlan({ style: { pixelize: { error: '크기를 바꾼 요청 실패' } } })
      await next(page).click()
      await expect(state(page)).toHaveText('픽셀화하지 못함', { timeout: 60_000 })
      await openPrevious(second.result)
      await ai.setPlan({ style: { pixelize: {} } })
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 손질로', { timeout: 60_000 })
      const third = await ready()
      expect(third.targetSize.width).toBe(first.targetSize.width + 16)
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
    const style = await publishStyleDraft(lib, styleDraft.draftId, edit)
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
      await page.locator('.ws-task').click()
      await page.getByRole('menuitem', { name: '디자인 고르기', exact: true }).click()
      await button(page, '3D 렌더').click()
      await expect(page.getByRole('region', { name: '3D 렌더에서 시안 추가' })).toBeVisible()
      await page.getByLabel('3D 렌더', { exact: true }).selectOption(model.meta.assetId)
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
      await button(page, '디자인 1판').click()
      await expect(info).toContainText('시안 1')
      await expect(info).not.toContainText('렌더 원본')
      await next(page).click()
      await next(page).click()
      await next(page).click()
      await expect(next(page)).toHaveText('개선한 시안 받기', { timeout: 30_000 })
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
      await expect(next(page)).toHaveText('받기 · 픽셀 손질로', { timeout: 60_000 })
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

test('아이템·소품·그림 이펙트에서 종류별 크기로 픽셀화해 첫 컷을 받는다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W81C-kinds')
  try {
    const { root } = fixture.library
    const samples: { name: string; settings: KindSettings; size: RegExp }[] = [
      { name: '열쇠', settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } }, size: /캔버스 32×32px · 긴 변/ },
      { name: '나무통', settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0,
        view: 'side', shadow: false, light: null, exitFrame: false } }, size: /바닥선/ },
      { name: '불꽃', settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 2, durationMs: 100, loop: true } },
        size: /프레임 32×32px · 첫 컷/ }
    ]
    const bytes = await readFile(join(DESIGN_PICTURES, 'cand1.png'))
    const targets = await Promise.all(samples.map(async ({ name, settings, size }) => {
      const { asset } = await createKindAsset({ root, name, request: `작은 ${name}`, gameId: null, settings })
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      await appendDesignCandidates(target, [{ bytes }])
      return { name, size, asset, target }
    }))
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      for (const { name, size, asset, target } of targets) {
        await button(page, name).click()
        await expect(design(page)).toBeVisible()
        await choose(page)
        await next(page).click()
        await button(page, '건너뛰기').click()
        await expect(page.getByRole('toolbar')).toContainText(size)
        await next(page).click()
        await expect(next(page)).toHaveText(/^받기 · /, { timeout: 30_000 })
        await next(page).click()
        const store = new StageStore<PixelDocument>(asset, target.stageId)
        await expect.poll(() => store.listVersions()).toEqual([1])
        const result = await page.evaluate((value) => window.aixelDesignRedraw.read(value), target)
        if (!result.ok) throw new Error(result.error)
        const confirmed = result.view.confirmed['1']
        expect(confirmed).toMatchObject({ width: 32, height: 32 })
        expect(result.view.candidates[confirmed.candidateId]?.pixelization.received?.runId).toBe(confirmed.runId)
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
      await button(page, '보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await page.getByLabel('실행할 AI').selectOption('codex')
      await page.getByLabel('모델', { exact: true }).fill('fake-touch')
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('몸 가운데 한 칸 지우기')
      await button(page, 'Codex에 다시 요청').click()
      await expect(button(page, '실행 취소')).toBeVisible({ timeout: 30_000 })
      const draft = await touch.readDraft()
      const image = spiritImage([[3, 3], [6, 6]])
      setPixel(image, cell.x, cell.y, BLUE)
      await touch.replaceDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', draft.origin!, draft)
      await button(page, '픽셀 손질로 돌아가기').click()
      const clash = page.getByRole('region', { name: '겹친 칸' })
      await expect(clash).toContainText('겹친 칸 1개', { timeout: 30_000 })
      await page.getByLabel('비교 방식').selectOption('split')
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
      await page.getByLabel('비교 기준').selectOption('request')
      await expect.poll(() => pictureCell('요청 당시')).toBe(RED)
      const label = choice === 'picks' ? '고른 대로 받은 뒤' : '모두 덮어쓴 뒤'
      await page.getByLabel('받은 뒤 그림').selectOption(choice)
      await expect(next(page)).toHaveText(choice === 'picks' ? '고른 대로 받기' : '모두 받기')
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
