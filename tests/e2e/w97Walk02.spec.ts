import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { importScene } from '../../src/core/methods/scene/import'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readDesignRedraw } from '../../src/core/stages/designRedraw'
import { readCandidates } from '../../src/core/stages/state'
import { createStyleDraft, publishStyleDraft, putStyleImages } from '../../src/core/styles'
import { backToLibrary, button, lnFixture } from './w74LnFixture'
import { DESIGN_PICTURES, pictureTools, pythonPath } from './w74Tasks'
import { currentStage, expectStepStatus, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const shot = (page: Page, name: string) => {
  const file = '02-' + name + '.png'
  const dir = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
}

async function profile(lib: Library, version: number, referenceHeight: number) {
  await writeFile(join(libraryPaths.profiles(lib.root), 'quarter.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'quarter', version, view: 'top', camera: 'quarter', tileSize: null,
    palette: null, style: null, referenceHeight, characters: [], items: []
  }))
}

for (const { name, view, camera } of [
  { name: '탑뷰', view: 'top', camera: 'top-down' },
  { name: '옆뷰', view: 'side', camera: 'side' },
  { name: '쿼터뷰', view: 'top', camera: 'quarter' }
] as const) {
  test(`W97 02 ${name}에서 AI 없이 픽셀화하고 손질 열기`, async () => {
    test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
    test.setTimeout(75_000)
    const fixture = await lnFixture(`W97 02 ${name} 앱 변환`)
    try {
      const { root } = fixture.library
      await writeFile(join(libraryPaths.profiles(root), 'game.json'), JSON.stringify({
        schemaVersion: 1, gameId: 'game', version: 1, view, camera, tileSize: null, palette: null,
        style: null, referenceHeight: 48, characters: [], items: []
      }))
      const { asset } = await createCharacter(root, { name, request: '등불지기', gameId: 'game', partRig: 'biped' })
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      const [candidate] = await appendDesignCandidates(target, [{
        bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), tool: 'human'
      }])
      await pickCandidate(target, candidate.id)
      if (camera === 'top-down') {
        await appendDesignCandidates(target, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), tool: 'human' }])
      }
      const design = new StageStore(asset, '01-design')
      const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
      await fixture.run(async (page) => {
        await button(page, name).click()
        const local = button(page, 'AI 없이 픽셀화 · 손질로')
        await expect(local).toHaveCount(0)
        await button(page, '시안 1로 확정').click()
        await expect(currentStage(page)).toHaveText('남길 특징')
        expect(await design.listVersions()).toEqual([])
        await expect(local).toHaveCount(0)
        await button(page, '건너뛰기').click()
        await expect(currentStage(page)).toHaveText('픽셀화')
        await expect(local).toBeEnabled({ timeout: 45_000 })
        await expect(local).toHaveAttribute('title', '앱 변환에는 남길 특징이 반영되지 않습니다.')

        const preview = await page.evaluate(async ({ target, candidateId }) => {
          const result = await window.aixelStages.previewDesign(target, { candidateId })
          if (!result.ok) throw new Error(result.error)
          return result.view
        }, { target, candidateId: candidate.id })
        if (view === 'top' && camera === 'top-down') {
          const size = page.getByRole('button', { name: /\d+×\d+/ }).first()
          await size.click()
          const dialog = page.getByRole('dialog', { name: '크기', exact: true })
          const width = dialog.getByLabel('캔버스 가로 (px)', { exact: true })
          await width.fill(String(preview.gameSize.width + 4))
          await dialog.getByRole('button', { name: '크기 적용' }).click()
          await expect(local).toBeDisabled()
          await expect(local).toHaveAttribute('title', /게임 크기 미리보기.*목표 크기를 맞춰 주세요/)
          expect(await design.listVersions()).toEqual([])
          await size.click()
          await width.fill(String(preview.gameSize.width))
          await dialog.getByRole('button', { name: '크기 적용' }).click()
          await expect(local).toBeEnabled()
        }

        await local.click()
        await expect(currentStage(page)).toHaveText('손질', { timeout: 30_000 })
        await expectStepStatus(page, '픽셀화', '끝')
        await expect(button(page, '픽셀 다시 계산')).toHaveCount(0)
        expect(await design.listVersions()).toEqual([1])
        expect(await pixel.listVersions()).toEqual([])
        const saved = await design.latestVersion()
        const draft = await pixel.readDraft()
        expect(draft.origin?.startedFrom).toMatchObject({
          assetId: target.assetId, stageId: '01-design', version: 1, hash: saved?.documentHash
        })
        const layer = draft.document.layers.find((entry) => entry.kind === 'pixel')
        const image = layer?.cels[draft.document.frames[0]?.id]?.image
        if (!image) throw new Error('손질에 넘긴 그림 없음')
        expect(await asset.blobs.get(image)).toEqual(Buffer.from(preview.preview.split(',')[1], 'base64'))
        await expect(page.locator('.dw-touch-canvas img').first()).toBeVisible()
        await openStage(page, /^픽셀화$/)
        await expect(button(page, '손질 열기')).toBeVisible()
        await button(page, '손질 열기').click()
        await expect(currentStage(page)).toHaveText('손질')
        if (camera === 'top-down') {
          await openStage(page, /^시안$/)
          await page.locator('.dw-candidates').getByRole('button', { name: '시안 2', exact: true }).click()
          await expect(page.locator('.ws-tab').filter({ has: page.locator('.ws-tab-name', { hasText: /^픽셀화$/ }) })).not.toContainText('끝')
          await openStage(page, /^픽셀화$/)
          await expect(local).toBeVisible()
          await expect(button(page, '손질 열기')).toHaveCount(0)
          expect(await design.listVersions()).toEqual([1])
        }
      })
      expect(await fixture.calls()).toEqual([])
    } finally {
      await fixture.dispose()
    }
  })
}

test('W97 02 시안에서 토리의 픽셀 그림 받기', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(210_000)
  const fixture = await lnFixture('W97 02 시안과 픽셀화')
  try {
    const lib = fixture.library
    const [original, redraw, alternate] = [1, 2, 3].map((number) => join(DESIGN_PICTURES, `cand${number}.png`))
    const bytes = await readFile(original)
    const styleDraft = await createStyleDraft(lib)
    const style = await publishStyleDraft(lib, styleDraft.draftId, {
      name: '등불 마을', description: '모자와 손, 등불의 실루엣이 뚜렷함.',
      representativeImages: await putStyleImages(lib, styleDraft, [{ bytes, name: '마을 주민' }]),
      paletteRef: null, pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
    }, styleDraft.revision)
    const { asset } = await createCharacter(lib.root, {
      name: '등불지기 토리', request: '등불을 들고 둥근 모자를 쓴 토리', gameId: null, partRig: 'biped',
      mannequin: false, styleRef: { styleId: style.styleId, version: style.version }
    })
    const { asset: direct } = await createCharacter(lib.root, { name: '토리 · 시안 확정 연습', request: '등불지기', gameId: null })
    await profile(lib, 1, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리 · 게임 연결본', request: '등불지기', gameId: 'quarter' })
    await profile(lib, 2, 40)
    for (const entry of [asset, direct, old]) {
      const target = { root: lib.root, assetId: entry.meta.assetId, stageId: '01-design' }
      const [candidate] = await appendDesignCandidates(target, [{ bytes, tool: 'codex' }])
      await pickCandidate(target, candidate.id)
    }
    const model = await importScene(lib, {
      name: '토리의 3D 참고', file: resolve('tests/fixtures/m9-3d/Kenney-character-a.glb'), baseDirection: 'e'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [originalCandidate] = await readCandidates(asset)
    const readCandidatePng = (hash: string) => asset.blobs.get({ hash, ext: 'png' })
    await fixture.ai.setPlan({ designFiles: [redraw, alternate] })

    await fixture.run(async (page) => {
      const pixelizationInApp = () => page.evaluate(async ({ target, id }) => {
        const result = await window.aixelDesignRedraw.read(target)
        if (!result.ok) throw new Error(result.error)
        return result.view.candidates[id].pixelization
      }, { target, id: originalCandidate.id })
      const control = (name: string | RegExp) => button(page, name)
      const candidate = (number: number) => page.locator('.dw-candidates').getByRole('button', { name: `시안 ${number}`, exact: true })

      await test.step('「시안」 → 「시안 요청」 또는 「시안 다시 요청」 → 「시안 요청 보내기」', async () => {
        await control('등불지기 토리').click()
        await expect(currentStage(page)).toHaveText('시안')
        const stand = page.locator('.ws-map .ws-tab[data-tab="stand"]')
        await expect(stand).toHaveAttribute('data-status', '해당 없음')
        await expect(stand).toBeDisabled()
        await page.setViewportSize({ width: 1280, height: 900 })
        const confirm = control('시안 1로 확정')
        const confirmX = (await confirm.boundingBox())!.x
        await control('시안 다시 요청 · AI').click()
        await page.getByLabel('요청 글').fill('둥근 모자와 손에 든 작은 등불이 잘 보이게 그려 주세요.')
        await page.getByLabel('시안 수').selectOption('2')
        const worker = page.getByRole('combobox', { name: /AI/ }).first()
        await worker.selectOption('codex')
        const codexModel = page.getByRole('textbox', { name: '모델', exact: true })
        await shot(page, '01-1280-시안-다시-요청')
        await expect(page.getByRole('combobox', { name: '계정', exact: true })).toBeInViewport({ ratio: 1 })
        await expect(codexModel).toBeInViewport({ ratio: 1 })
        expect((await confirm.boundingBox())!.x).toBe(confirmX)
        await page.setViewportSize({ width: 1440, height: 900 })
        await control('시안 요청 보내기').click()
        await expect(candidate(3)).toBeVisible({ timeout: 60_000 })
        await candidate(3).click()
        await expect(candidate(3)).toHaveAttribute('aria-pressed', 'true')
        const tools = pictureTools(page)
        await tools.getByRole('button', { name: '밀어 보기', exact: true }).click()
        await expect(page.getByRole('slider', { name: '밀기' })).toBeVisible()
        await shot(page, '01-다시-요청한-시안')
        await tools.getByRole('button', { name: /^견줄 그림 ·/ }).click()
        await tools.getByLabel('비교 방식').selectOption('나란히')
        await page.keyboard.press('Escape')
      })

      await test.step('「시안」 → 「시안 지우개」', async () => {
        await candidate(1).click()
        await control('지우개').click()
        const canvas = page.getByLabel('시안 1 지우개')
        await expect(canvas).toBeVisible()
        const originalBytes = await readCandidatePng(originalCandidate.blob)
        const image = decodePng(originalBytes)
        const { width, height } = image
        const x = Math.floor(width / 2)
        const y = Math.floor(height / 2)
        const offset = (y * width + x) * 4
        expect(image.data[offset + 3]).toBeGreaterThan(0)
        await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement, p) =>
          el.getContext('2d')!.getImageData(p.x, p.y, 1, 1).data[3], { x, y })).toBe(image.data[offset + 3])
        await canvas.evaluate((el: HTMLCanvasElement) => {
          el.addEventListener('pointerdown', (event) => {
            const rect = el.getBoundingClientRect()
            el.dataset.pressX = String((event.clientX - rect.left) * el.width / rect.width)
            el.dataset.pressY = String((event.clientY - rect.top) * el.height / rect.height)
          }, { once: true })
        })
        const bounds = (await canvas.boundingBox())!
        await page.mouse.click(bounds.x + (x + .5) * bounds.width / width, bounds.y + (y + .5) * bounds.height / height)
        const [pressX, pressY] = await canvas.evaluate((el: HTMLCanvasElement) =>
          [Number(el.dataset.pressX), Number(el.dataset.pressY)])
        const save = control('새 시안으로 저장')
        await expect(save).toBeEnabled()
        await save.click()
        await expect(candidate(4)).toBeVisible()
        const [source, , , erased] = await readCandidates(asset)
        expect(erased).toMatchObject({ tool: 'human', note: '시안 1에서 지움' })
        expect(source.blob).toBe(originalCandidate.blob)
        expect(await readCandidatePng(source.blob)).toEqual(originalBytes)
        const saved = decodePng(await readCandidatePng(erased.blob))
        expect(saved).toMatchObject({ width, height })
        expect(saved.data[offset + 3]).toBe(0)
        const radius = Math.max(2, Math.round(Math.max(width, height) / 48))
        const expected = image.data.slice()
        for (let yy = 0; yy < height; yy++) {
          for (let xx = 0; xx < width; xx++) {
            const cell = (yy * width + xx) * 4
            if ((xx + .5 - pressX) ** 2 + (yy + .5 - pressY) ** 2 <= radius ** 2) expected.fill(0, cell, cell + 4)
          }
        }
        expect(Buffer.from(saved.data).equals(Buffer.from(expected))).toBe(true)
        await shot(page, '02-지운-시안')
      })

      await test.step('「시안」 → 「3D 렌더」 → 「렌더를 시안으로 추가」', async () => {
        await backToLibrary(page)
        await control('토리의 3D 참고').click()
        await control('기본값으로 렌더까지').click()
        await expect(control('받기')).toBeEnabled({ timeout: 45_000 })
        await control('받기').click()
        await control('1판으로 확정').click()
        await expect(page.locator('.ws-state')).toHaveText('1판 확정')
        await backToLibrary(page)
        await control('등불지기 토리').click()
        await openStage(page, /^시안/)
        await control('보기').click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        await control('3D 렌더').click()
        const picker = page.getByRole('region', { name: '3D 렌더에서 시안 추가' })
        await picker.getByLabel('3D 렌더', { exact: true }).selectOption(model.meta.assetId)
        await picker.getByLabel('렌더 방향').selectOption('w')
        const render = page.getByAltText('고른 3D 렌더 컷')
        await expect(render).toBeVisible()
        await expect(render).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await shot(page, '03-render-background')
        await control('렌더를 시안으로 추가').click()
        await expect(candidate(5)).toBeVisible()
        expect((await readCandidates(asset))[4].inputs).toMatchObject([
          { assetId: model.meta.assetId, version: 1, pick: { design: { direction: 'w', frame: 0 } } }
        ])
        await shot(page, '03-렌더-시안')
      })

      await test.step('「남길 특징」 → 「이미지 개선」 → 「개선한 시안 받기」 또는 「건너뛰기」', async () => {
        await candidate(1).click()
        await control(/^시안 [12](로|으로) 확정$/).click()
        const features = page.getByRole('region', { name: '남길 특징', exact: true })
        await page.setViewportSize({ width: 1280, height: 900 })
        await expect(page.locator('details.dw-feature-list')).toBeVisible()
        const image = page.getByAltText('시안 1과 남길 특징', { exact: true })
        await expect(image).toBeVisible()
        const dragPicture = async (x: number, y: number, w: number, h: number) => {
          await image.scrollIntoViewIfNeeded()
          const bounds = (await image.boundingBox())!
          await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y)
          await page.mouse.down()
          await page.mouse.move(bounds.x + bounds.width * (x + w), bounds.y + bounds.height * (y + h), { steps: 4 })
          await page.mouse.up()
        }
        const addFeature = async (name: string, x: number, y: number, w: number, h: number) => {
          await features.getByRole('button', { name: '특징 더하기' }).click()
          await features.getByLabel('새 특징 이름').fill(name)
          await dragPicture(x, y, w, h)
          await features.getByRole('button', { name: '새 특징 끝' }).click()
          await expect(features.getByText(name, { exact: true })).toBeVisible()
        }
        await addFeature('둥근 모자', 0.35, 0.17, 0.3, 0.26)
        await addFeature('눈', 0.49, 0.35, 0.09, 0.05)
        await addFeature('망토', 0.24, 0.49, 0.09, 0.17)
        await addFeature('검', 0.72, 0.71, 0.2, 0.1)
        await addFeature('장화', 0.28, 0.88, 0.15, 0.08)
        const remove = features.getByRole('button', { name: /빼기$/ })
        await expect(remove).toHaveCount(5)
        await shot(page, '03-five-features')
        for (const button of await remove.all()) {
          await button.scrollIntoViewIfNeeded()
          await expect(button).toBeInViewport({ ratio: 1 })
          expect(await button.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            return document.elementFromPoint(rect.right - 2, rect.bottom - 2)?.closest('button') === element
          })).toBe(true)
        }
        await control('보기').click()
        await page.getByRole('menuitemradio', { name: '어두움' }).click()
        await expect(page.locator('.dw-canvas .redraw-picture').first()).toHaveCSS('background-color', 'rgb(0, 0, 0)')
        await expect(page.getByRole('region', { name: '그림', exact: true })).toHaveAttribute('data-canvas-background', 'black')
        await page.getByLabel('색 표본', { exact: true }).selectOption({ label: '둥근 모자' })
        await dragPicture(0.46, 0.25, 0.08, 0.07)
        await expect(page.getByLabel('둥근 모자 색 표본')).toBeVisible()
        await page.getByLabel('색 표본', { exact: true }).selectOption({ label: '둥근 모자' })
        await page.getByRole('button', { name: '일부 지우기' }).click()
        await expect(page.locator('.redraw-drawing .redraw-box-name')).toHaveCount(0)
        await dragPicture(0.48, 0.27, 0.008, 0.008)
        await expect(page.getByLabel('둥근 모자 표본에서 지운 부분')).toBeVisible()
        await page.getByLabel('색 표본', { exact: true }).selectOption({ label: '둥근 모자' })
        await shot(page, '04-표본-일부-지우기')
        await page.getByLabel('색 표본', { exact: true }).selectOption({ label: '눈' })
        await dragPicture(0.51, 0.36, 0.008, 0.008)
        await expect(page.getByLabel('눈 색 표본')).toBeVisible()
        await shot(page, '04-색-표본')
        await openStage(page, /^이미지 개선$/)
        await expect(currentStage(page)).toHaveText('이미지 개선')
        await expect(control('건너뛰기')).toBeInViewport({ ratio: 1 })
        await control('건너뛰기').click()
        await page.setViewportSize({ width: 1440, height: 900 })
        await expect(currentStage(page)).toHaveText('픽셀화')
        await expectStepStatus(page, '이미지 개선', '선택')
        await expect(page.getByLabel('픽셀화 원본')).toHaveValue('design')
        await shot(page, '04-improve-skipped')
        await openStage(page, /^이미지 개선$/)
        await fixture.ai.setPlan({ style: { redraw: { png: redraw }, pixelize: {} } })
        await control('이미지 개선 · AI').click()
        const take = control('받기 · 픽셀화로')
        await expect(take).toBeEnabled({ timeout: 60_000 })
        await expect(page.getByAltText('개선한 시안', { exact: true })).toBeVisible()
        await shot(page, '04-개선-전후')
        await take.click()
        await expect(page.getByLabel('픽셀화 원본')).toHaveValue('improved')
        const local = control('AI 없이 픽셀화 · 손질로')
        await expect(local).toBeDisabled()
        await expect(local).toHaveAttribute('title', /시안 원본을 골라 주세요/)
      })

      await test.step('「픽셀화」 → 「픽셀화 원본」 → 「크기」 → 「픽셀화 AI」 → 「픽셀화 요청」 → 「받기 · 픽셀 손질로」', async () => {
        const source = page.getByLabel('픽셀화 원본')
        const engine = page.getByLabel('픽셀화 AI')
        const openEngine = () => control('픽셀화 요청 · AI와 모델 고르기').click()
        await source.selectOption('design')
        await openEngine()
        await engine.selectOption('claude')
        await expect(engine.locator('option:checked')).toHaveText('Claude · sonnet · high')
        await page.keyboard.press('Escape')
        await fixture.ai.setPlan({ style: { redraw: { png: redraw, waitMs: 30_000 }, pixelize: {} } })
        await control('픽셀화 요청 · AI').click()
        await expect(page.locator('.ws-state')).toContainText('큰 그림 준비 중')
        await expect.poll(async () =>
          (await pixelizationInApp()).running?.engine?.tool
        ).toBe('codex')
        await shot(page, '05-큰-그림-준비')
        await control('그만두기').click()
        await openEngine()
        await expect(engine.locator('option:checked')).toHaveText('Claude · sonnet · high')
        await engine.selectOption('codex')
        await page.keyboard.press('Escape')
        await source.selectOption('improved')
        const size = page.getByRole('button', { name: /\d+\s*[×x]\s*\d+/ }).first()
        await size.click()
        const dialog = page.getByRole('dialog', { name: '크기', exact: true })
        const method = dialog.getByLabel('초안 방식')
        await expect(method).toHaveValue('area', { timeout: 2500 })
        await shot(page, '05-픽셀화-크기')
        await method.selectOption({ label: '가장 많이 쓰인 색 (D)' })
        await dialog.getByRole('button', { name: '취소' }).click()
        await size.click()
        await expect(method).toHaveValue('area')
        await dialog.getByLabel('캔버스 가로 (px)', { exact: true }).fill('72')
        await dialog.getByLabel('캔버스 세로 (px)', { exact: true }).fill('68')
        await dialog.getByLabel('캐릭터 키 (px)', { exact: true }).fill('48')
        await dialog.getByRole('button', { name: '크기 적용' }).click()
        await expect(size).toContainText('72×68')
        const take = control('받기 · 손질로')
        await shot(page, '05-픽셀화-요청')
        await openEngine()
        await expect(engine.locator('option:checked')).toHaveText('Codex · gpt-6.2-sol · high')
        await page.keyboard.press('Escape')
        await fixture.ai.setPlan({ style: { pixelize: { waitMs: 2000 } } })
        const watch = await page.locator('.ws-state').evaluateHandle((element) => {
          const steps: string[] = []
          const observer = new MutationObserver(() => steps.push(element.textContent ?? ''))
          observer.observe(element, { subtree: true, childList: true, characterData: true })
          return { observer, steps }
        })
        await control('픽셀화 요청 · AI').click()
        await expect(control('그만두기')).toBeEnabled()
        await shot(page, '05-픽셀화-진행')
        await expect(page.locator('header.top')).toContainText('픽셀화 중')
        await expect(page.locator('.ws-state')).toContainText('손질 1/1', { timeout: 30_000 })
        const running = (await pixelizationInApp()).running
        expect(running?.engine).toMatchObject({ tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' })
        await shot(page, '05-픽셀화-손질')
        const steps = await watch.evaluate(({ observer, steps }) => {
          observer.disconnect()
          return steps
        })
        expect(steps.join(' ')).toMatch(/큰 그림.*격자 복원.*색.*손질 1\/1/)
        await expect(take).toBeEnabled({ timeout: 90_000 })
        await expect(control('AI 없이 픽셀화 · 손질로')).toHaveCount(0)
        const area = (await readDesignRedraw(target)).candidates[originalCandidate.id].pixelization.last
        if (area?.state !== 'ready') throw new Error('A 초안을 읽을 수 없습니다.')

        await size.click()
        await method.selectOption('dominant')
        await shot(page, '05-픽셀화-크기-D')
        await dialog.getByRole('button', { name: '크기 적용' }).click()
        await size.click()
        await expect(method).toHaveValue('dominant')
        await dialog.getByRole('button', { name: '취소' }).click()
        await expect(take).toHaveCount(0, { timeout: 2500 })
        await expect(control('픽셀화 요청 · AI')).toBeEnabled()
        await expect(page.getByText('초안 방식이 바뀌었습니다. 다시 픽셀화해 주세요.', { exact: true })).toBeVisible({ timeout: 2500 })
        await shot(page, '05-초안-방식-변경')
        await expect(control('AI 없이 픽셀화 · 손질로')).toBeVisible()

        await openStage(page, /^시안$/)
        await candidate(2).click()
        await control(/^시안 [12](로|으로) 확정$/).click()
        await control('건너뛰기').click()
        await size.click()
        await expect(method).toHaveValue('area', { timeout: 2500 })
        await dialog.getByRole('button', { name: '취소' }).click()
        await backToLibrary(page)
        await control('등불지기 토리').click()
        await openStage(page, /^시안$/)
        await candidate(1).click()
        await openStage(page, /^픽셀화$/)
        await size.click()
        await expect(method).toHaveValue('dominant', { timeout: 2500 })
        await dialog.getByRole('button', { name: '취소' }).click()
        const improved = (await readDesignRedraw(target)).candidates[originalCandidate.id].improved
        expect(improved?.hash).toBeTruthy()
        expect(improved?.hash).not.toBe(originalCandidate.blob)
        await control('결과 버리기').click()
        await expect(control('결과 버리기')).toHaveCount(0)
        expect((await readDesignRedraw(target)).candidates[originalCandidate.id].pixelization.last?.state).not.toBe('ready')
        const retry = control(/^(픽셀화 요청|다시 픽셀화)( · AI)?$/).filter({ visible: true })
        const resumePixelization = control('픽셀화로')
        await expect(retry.or(resumePixelization).first()).toBeVisible()
        if (await resumePixelization.isVisible()) await resumePixelization.click()
        await expect(retry).toBeEnabled()
        await retry.click()
        await expect(take).toBeEnabled({ timeout: 90_000 })
        await expect(page.getByAltText('픽셀화 결과', { exact: true })).toBeVisible()
        const dominant = (await readDesignRedraw(target)).candidates[originalCandidate.id].pixelization.last
        if (dominant?.state !== 'ready') throw new Error('D 초안을 읽을 수 없습니다.')
        expect(area.draftMethod).toBe('area')
        expect(dominant.draftMethod).toBe('dominant')
        expect(dominant.sourceHash).toBe(area.sourceHash)
        expect(dominant.targetSize).toEqual(area.targetSize)
        expect(dominant.draft).not.toBe(area.draft)
        await take.click()
        await expect(page.locator('[data-workspace-touch]')).toBeVisible()
        await expect(currentStage(page)).toHaveText('손질')
        const received = (await readDesignRedraw(target)).candidates[originalCandidate.id].pixelization.received!
        expect(received).toMatchObject({ sourceHash: improved!.hash, draftMethod: 'dominant', targetSize: { width: 72, height: 68, characterHeight: 48 } })
        expect(decodePng(await readCandidatePng(received.resultHash))).toMatchObject({ width: 72, height: 68 })
        await shot(page, '05-픽셀-손질로')
        await openStage(page, '남길 특징')
        await expect(currentStage(page)).toHaveText('남길 특징')
        await expectStepStatus(page, '픽셀화', '끝')
        await shot(page, '05-return-to-features')
        await openStage(page, '손질')
        await openStage(page, '이미지 개선')
        await expect(currentStage(page)).toHaveText('이미지 개선')
        await expectStepStatus(page, '픽셀화', '끝')

        await openStage(page, /^픽셀화$/)
        await source.selectOption('design')
        const preview = await page.evaluate(async ({ target, candidateId }) => {
          const result = await window.aixelStages.previewDesign(target, { candidateId })
          if (!result.ok) throw new Error(result.error)
          return result.view
        }, { target, candidateId: originalCandidate.id })
        await size.click()
        await dialog.getByLabel('캔버스 가로 (px)', { exact: true }).fill(String(preview.gameSize.width))
        await dialog.getByLabel('캔버스 세로 (px)', { exact: true }).fill(String(preview.gameSize.height))
        await dialog.getByLabel('캐릭터 키 (px)', { exact: true }).fill(String(preview.characterHeight))
        await dialog.getByRole('button', { name: '크기 적용' }).click()
        const local = control('AI 없이 픽셀화 · 손질로')
        await expect(local).toBeEnabled({ timeout: 45_000 })
        await local.click()
        await expect(currentStage(page)).toHaveText('손질')
        const saved = await new StageStore(asset, '01-design').latestVersion()
        expect(saved).toMatchObject({ version: 2, candidateId: originalCandidate.id })
        const pixel = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
        expect(pixel.origin?.startedFrom).toMatchObject({ version: 2, hash: saved?.documentHash })
      })

      await test.step('시안은 남길 특징을 열고, 픽셀화 받기에서 디자인 판을 확정한다', async () => {
        await backToLibrary(page)
        await control('토리 · 시안 확정 연습').click()
        const confirm = control('시안 1로 확정')
        await expect(confirm).toBeEnabled({ timeout: 60_000 })
        await shot(page, '06-디자인-도구')
        await confirm.click()
        await expect(currentStage(page)).toHaveText('남길 특징')
        expect(await new StageStore(direct, '01-design').listVersions()).toEqual([])
        await control('건너뛰기').click()
        await control('픽셀화 요청 · AI').click()
        const take = control('받기 · 손질로')
        await expect(take).toBeEnabled({ timeout: 60_000 })
        await take.click()
        await expect.poll(() => new StageStore(direct, '01-design').listVersions()).toEqual([1])
        await expect(currentStage(page)).toHaveText('손질')
        await shot(page, '06-디자인-확정')
      })

      await test.step('시안과 손질에서 공통 배경을 이어 쓴다', async () => {
        await backToLibrary(page)
        await control('등불지기 토리').click()
        await openStage(page, /^시안$/)
        await expect(currentStage(page)).toHaveText('시안')
        await expect(candidate(1)).toBeVisible()
        const menu = () => page.getByRole('menu', { name: '보기', exact: true })
        await control('보기').click()
        await menu().getByRole('menuitemradio', { name: '밝음' }).click()
        await openStage(page, /^손질$/)
        await expect(currentStage(page)).toHaveText('손질')
        const canvas = page.locator('.ws-canvas')
        await expect(canvas).toHaveAttribute('data-canvas-background', 'white')
        const picture = canvas.locator('.pic').first()
        await expect(picture).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await control('보기').click()
        await expect(menu().getByRole('menuitemradio', { name: '밝음' })).toBeChecked()
        await menu().getByRole('menuitemradio', { name: '체크' }).click()
        await expect(picture).toHaveCSS('background-image', /repeating-conic-gradient/)
        await shot(page, '06-touch-background')
        await backToLibrary(page)
        await control('등불지기 토리').click()
        await openStage(page, /^시안$/)
        await expect(currentStage(page)).toHaveText('시안')
        await expect(candidate(1)).toBeVisible()
        await control('보기').click()
        await expect(menu().getByRole('menuitemradio', { name: '체크' })).toBeChecked()
        await page.keyboard.press('Escape')
      })

      await test.step('「라이브러리」 → 「지금 기준으로 새로 만들기」', async () => {
        await backToLibrary(page)
        const row = page.locator('.asset-row').filter({ hasText: '토리 · 게임 연결본' })
        await expect(row.getByText('옛 기준', { exact: true })).toHaveAttribute('title', /1판에서 2판으로 바뀜/)
        await row.getByRole('button', { name: '지금 기준으로 새로 만들기', exact: true }).click()
        await expect(page.getByText(/시안 1에서 2판 기준 새 에셋을 만들었습니다/)).toBeVisible()
        await expect(currentStage(page)).toHaveText('남길 특징')
        await expect(page.locator('.ws-note')).toContainText('새 기준으로 픽셀화하기 전에 남길 특징을 확인하세요.')
        await shot(page, '07-지금-기준으로')
        const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
        const copies = assets.filter(({ meta }) => meta.name === old.meta.name)
        expect(copies.map(({ meta }) => meta.profile?.version).sort()).toEqual([1, 2])
        const made = copies.find(({ meta }) => meta.assetId !== old.meta.assetId)!
        expect((await readCandidates(made))[0].blob).toBe((await readCandidates(old))[0].blob)
      })
    })
  } finally {
    await fixture.dispose()
  }
})
